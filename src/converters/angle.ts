/** 把角度规整到 0、90、180、270。 */
export function normalizeAngle(a: number): number {
  return (((Math.round(a / 90) * 90) % 360) + 360) % 360;
}
