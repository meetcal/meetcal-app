const { posix, relative } = require('node:path');

const LAYER_ORDER_RULE = 'meetcal-layers/layer-order';

const APP_LAYERS_LOWEST_FIRST = [
  ['src/lib/', 'src/utils/'],
  ['src/contexts/', 'src/hooks/'],
  ['src/components/'],
  ['src/app/'],
];
const APP_ORDER = "The app's layers, lowest first: src/lib and src/utils, src/contexts and src/hooks, src/components, src/app. Move what both need to the lower one.";

const appLayers = APP_LAYERS_LOWEST_FIRST.flatMap((folders, level) =>
  folders.map((folder) => ({ in: folder, refuses: APP_LAYERS_LOWEST_FIRST.slice(level + 1).flat(), instead: APP_ORDER })),
);

const CONVEX_FOUNDATION = ['convex/lib/', 'convex/_generated/', 'convex/schema'];

const LAYERS = [
  ...appLayers,
  {
    in: 'src/app/',
    refuses: ['src/lib/networkUtils', 'src/lib/database/queries'],
    instead: 'A screen draws what a hook answers: call useIsOffline, useNameSearch or useMutableResource, or write the request in a hook in src/hooks.',
  },
  { in: 'convex/lib/', allows: CONVEX_FOUNDATION, instead: 'convex/lib is what every other Convex folder builds on: move what both need into convex/lib.' },
  { in: 'convex/ingest/', refuses: ['convex/scrapers/'], instead: 'The write path does not depend on a scraper: a rule both need belongs in convex/lib.' },
  { in: 'convex/views/', refuses: ['convex/scrapers/'], instead: 'Views do not depend on a scraper: a rule both need belongs in convex/lib.' },
  {
    in: 'convex/scrapers/lib/',
    allows: ['convex/scrapers/lib/', ...CONVEX_FOUNDATION],
    instead: 'convex/scrapers/lib sits below the parsers and the jobs: move what both need into convex/scrapers/lib.',
  },
];

const APP_ALIAS = '@/';

const targetOf = (importer, specifier) => {
  if (specifier.startsWith(APP_ALIAS)) return `src/${specifier.slice(APP_ALIAS.length)}`;
  return specifier.startsWith('.') ? posix.join(posix.dirname(importer), specifier) : null;
};

const isIn = (target, folders) => folders.some((folder) => target.startsWith(folder));

const isRefused = (layer, target) => (layer.allows ? !isIn(target, layer.allows) : isIn(target, layer.refuses));

const layerOrder = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep a lower layer from importing the layers built on it' },
    schema: [],
    messages: { layerOrder: '{{layer}} may not import {{target}}. {{instead}}' },
  },
  create(context) {
    const importer = relative(context.cwd, context.filename).replaceAll('\\', '/');
    const layers = LAYERS.filter((layer) => importer.startsWith(layer.in));
    if (layers.length === 0) return {};
    const check = (source) => {
      if (source?.type !== 'Literal' || typeof source.value !== 'string') return;
      const target = targetOf(importer, source.value);
      const layer = target === null ? undefined : layers.find((candidate) => isRefused(candidate, target));
      if (layer) context.report({ node: source, messageId: 'layerOrder', data: { layer: layer.in, target, instead: layer.instead } });
    };
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      TSImportType: (node) => check(node.source ?? node.argument?.literal ?? node.argument),
    };
  },
};

module.exports = {
  meta: { name: 'meetcal-layers' },
  rules: { 'layer-order': layerOrder },
  LAYER_ORDER_RULE,
};
