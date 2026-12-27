/** What the page remembers of the messages that arrive while it is open. */
interface Kind { id: number; category: string }

/** Every category has places of its own, so that hundreds of aircraft do not push out a rare message. */
const PLACES = 150;

/** The list with a new message on top; when its category is full, the oldest one of that category goes. */
export function remember<T extends Kind>(list: T[], e: T, places = PLACES): T[] {
  let n = 1;
  return [e, ...list.filter((x) => x.category !== e.category || ++n <= places)];
}

/** The newest messages for a short list: some of every category first, the rest filled up in order. */
export function mixed<T extends Kind>(list: T[], all: number, each: number): T[] {
  const n = new Map<string, number>(), chosen = new Set<T>();
  for (const e of list) {
    const k = (n.get(e.category) ?? 0) + 1;
    n.set(e.category, k);
    if (k <= each && chosen.size < all) chosen.add(e);
  }
  for (const e of list) {
    if (chosen.size >= all) break;
    chosen.add(e);
  }
  return list.filter((e) => chosen.has(e));
}
