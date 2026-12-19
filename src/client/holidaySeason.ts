export function isHolidaySeason(now: Date): boolean {
  return now >= new Date(2026, 11, 19) && now < new Date(2027, 0, 15);
}
