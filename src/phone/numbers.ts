// +1 numbers outside the US and Canada, premium lines, and Alaska, where calls cost several times more.
const BLOCKED_AREAS = new Set(
  "242 246 264 268 284 345 441 473 649 658 664 721 758 767 784 809 829 849 868 869 876 900 907".split(" "),
);

/** Turns what someone typed into +1XXXXXXXXXX, or null if we will not call it. */
export function usNumber(typed: string): string | null {
  const digits = typed.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) return null;
  const area = digits.slice(0, 3);
  const exchange = digits.slice(3, 6);
  if (BLOCKED_AREAS.has(area) || exchange === "976" || /11$/.test(exchange) || /11$/.test(area)) return null;
  return `+1${digits}`;
}

export function prettyNumber(number: string): string {
  const [, area, exchange, line] = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(number) ?? [];
  return area ? `(${area}) ${exchange}-${line}` : number;
}

const UNITS =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");

/** The groups of digits in a sentence: "it's four eight, two nine" gives ["4829"]. */
export function digitGroups(speech: string): string[] {
  const groups: string[] = [];
  let current = "";
  let ten = "";
  const flushTen = () => {
    current += ten && `${ten}0`;
    ten = "";
  };
  for (const word of speech.toLowerCase().match(/[a-z]+|\d+/g) ?? []) {
    const unit = word === "oh" || word === "o" ? 0 : UNITS.indexOf(word);
    if (/^\d+$/.test(word)) {
      flushTen();
      current += word;
    } else if (TENS.includes(word)) {
      flushTen();
      ten = String(TENS.indexOf(word) + 2);
    } else if (unit >= 0) {
      if (ten && unit >= 1 && unit <= 9) {
        current += `${ten}${unit}`;
        ten = "";
      } else {
        flushTen();
        current += unit;
      }
    } else {
      flushTen();
      if (current) groups.push(current);
      current = "";
    }
  }
  flushTen();
  if (current) groups.push(current);
  return groups;
}
