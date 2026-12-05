export function weightClassSort(a: string, b: string): number {
  const aVal = parseWeightClass(a);
  const bVal = parseWeightClass(b);
  if (aVal === bVal) return 0;
  if (aVal === Infinity) return 1;
  if (bVal === Infinity) return -1;
  return aVal - bVal;
}

function parseWeightClass(weightClass: string): number {
  if (weightClass.includes('+')) return Infinity;
  const leading = parseInt(weightClass, 10);
  if (!Number.isNaN(leading)) return leading;
  const digitsOnly = parseInt(weightClass.replace(/[^\d]/g, ''), 10);
  return Number.isNaN(digitsOnly) ? Infinity : digitsOnly;
}
