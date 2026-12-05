const PY_FLOAT = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

export function pyFloat(text: string): number | null {
  const trimmed = text.trim();
  return PY_FLOAT.test(trimmed) ? Number(trimmed) : null;
}

export function pyInt(text: string): number | null {
  const value = pyFloat(text);
  return value !== null && Number.isFinite(value) ? Math.trunc(value) : null;
}
