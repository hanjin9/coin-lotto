export function parseLotteryNumbers(value: string | null | undefined): number[] {
  if (!value) return [];

  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed
        .map((number) => Number(number))
        .filter((number) => Number.isInteger(number));
    }
  } catch {
    // Legacy rows may store numbers as comma-separated text.
  }

  return value
    .split(",")
    .map((number) => Number(number.trim()))
    .filter((number) => Number.isInteger(number));
}
