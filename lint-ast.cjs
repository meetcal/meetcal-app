const MAX_VISITED_NODES = 100_000;

const childNodes = (sourceCode, node) => {
  const keys = sourceCode.visitorKeys[node.type] ?? [];
  const children = [];
  for (const key of keys) {
    const value = node[key];
    if (Array.isArray(value)) children.push(...value.filter((child) => child && typeof child.type === 'string'));
    else if (value && typeof value.type === 'string') children.push(value);
  }
  return children;
};

const hasDescendant = (sourceCode, node, matches) => {
  const pending = childNodes(sourceCode, node);
  for (let visited = 0; pending.length > 0 && visited < MAX_VISITED_NODES; visited += 1) {
    const current = pending.pop();
    if (matches(current)) return true;
    pending.push(...childNodes(sourceCode, current));
  }
  return false;
};

const isNamed = (node, name) => node?.type === 'Identifier' && node.name === name;

const isMemberCall = (node, objectName, propertyName) =>
  node?.type === 'CallExpression' &&
  node.callee?.type === 'MemberExpression' &&
  isNamed(node.callee.object, objectName) &&
  isNamed(node.callee.property, propertyName);

const isCallOfMethod = (node, methodNames) =>
  node?.type === 'CallExpression' &&
  node.callee?.type === 'MemberExpression' &&
  node.callee.property?.type === 'Identifier' &&
  methodNames.includes(node.callee.property.name);

module.exports = { childNodes, hasDescendant, isCallOfMethod, isMemberCall, isNamed };
