/** Runs `fn` over a list a few at a time, keeping the order. For calls to someone else's API (Google Drive). */
export async function mapFew<T, R>(list: T[], fn: (item: T) => Promise<R>, atOnce = 6): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < list.length; i += atOnce) out.push(...await Promise.all(list.slice(i, i + atOnce).map(fn)))
  return out
}
