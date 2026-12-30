/**
 * Capy names: przydomek-imię, easy to remember, no hint of location.
 * The Ranch Foreman gives them, unique among active Capies of all herds. The
 * pool comes from the runner, which named Capies itself before.
 */

const NICKNAMES = [
  'dziwna',
  'lubiana',
  'cicha',
  'bystra',
  'leniwa',
  'dzielna',
  'wesoła',
  'sprytna',
  'spokojna',
  'ciekawska',
  'uparta',
  'czujna',
  'pogodna',
  'zwinna',
  'mądra',
  'skromna',
  'śmiała',
  'puszysta',
  'senna',
  'radosna',
];

const NAMES = [
  'anna',
  'olga',
  'zofia',
  'maria',
  'ewa',
  'hanna',
  'julia',
  'kinga',
  'lena',
  'marta',
  'nina',
  'ola',
  'pola',
  'róża',
  'tola',
  'wanda',
  'zuzanna',
  'basia',
  'celina',
  'dorota',
];

const ascii = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/Ł/g, 'L');

/**
 * A free name. The pool has 400 pairs, far fewer than many herds need, so
 * after a few collisions a random number is added, from a range that grows
 * with each attempt. `taken` is asked a bounded number of times per range.
 */
export function capyName(
  taken: (name: string) => boolean,
  random: () => number = Math.random,
): string {
  const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];
  const base = () => ascii(`${pick(NICKNAMES)}-${pick(NAMES)}`);
  for (let i = 0; i < 20; i++) {
    const name = base();
    if (!taken(name)) return name;
  }
  for (let range = 100; ; range *= 10) {
    for (let i = 0; i < 20; i++) {
      const name = `${base()}-${2 + Math.floor(random() * range)}`;
      if (!taken(name)) return name;
    }
  }
}
