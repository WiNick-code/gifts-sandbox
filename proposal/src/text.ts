// Русские формы множественного числа: pluralRu(3, 'позиция', 'позиции', 'позиций') → «позиции».

export function pluralRu(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(n));
  const m10 = abs % 10;
  const m100 = abs % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}

// «1 234 567» — группы по три, без дробной части.
export function formatInt(n: number): string {
  return Math.round(Number(n) || 0).toLocaleString('ru-RU');
}

// «1 234 567 ₽»: копейки отбрасываются только в показе — расчёты идут в копейках.
export function formatMoney(rub: number): string {
  return `${formatInt(rub)} ₽`;
}
