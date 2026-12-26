export function cn(
  ...values: Array<string | number | boolean | null | undefined>
): string {
  return values.filter((v): v is string | number => Boolean(v) && v !== true).join(" ");
}
