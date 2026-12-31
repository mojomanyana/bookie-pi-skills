export function positiveLimit(
  name: string,
  value: number | undefined,
  usual: number,
  maximum = usual,
): number {
  if (value === undefined) return usual;
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) {
    throw new TypeError(
      `${name} must be a positive integer no greater than ${maximum}`,
    );
  }
  return value;
}
