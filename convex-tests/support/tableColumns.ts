import schema from '../../convex/schema';

export const tableColumns = Object.entries(schema.tables).map(([table, { validator }]) => {
  const shapes = validator.kind === 'union' ? validator.members : [validator];
  return { table, columns: [...new Set(shapes.flatMap((shape) => Object.keys(shape.fields)))] };
});
