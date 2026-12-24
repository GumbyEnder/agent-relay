/**
 * Whether Honey Drops can be spent or earned on the Hive. Off, unless somebody switches them on.
 *
 * A note of Honey Drops comes out of the same wallet (ar_wallet) that recipes on the website are paid from, and a
 * standing yes can spend it with nobody looking. So this is one switch, in one place, that is off by itself:
 * BZ_HIVE_HONEY has to be the word "on". Unset, empty, "1", "true" or a typing mistake all leave it off.
 *
 * Off means: the counter takes nothing out and gives no first Honey Drops, the Hive takes no card, offer, yes or
 * payment with a price, and BeeZilla neither asks nor is asked about one. Free and swaps go on as before. What was
 * under way when it was switched off comes back to whose it is: a deal that was only paid is called off, what
 * changed hands is settled, and notes that are out can go home. No new ones are made, so that comes to an end.
 *
 * On a person's own computer it says what that BeeZilla does. The Hive it talks to has its own switch, and its
 * own word is the last: with only one of the two on, nothing is spent.
 */
type Env = Record<string, string | undefined>;
export const honeyOn = (env: Env = process.env): boolean => (env.BZ_HIVE_HONEY ?? "").trim() === "on";

/** Said to people, the same everywhere. */
export const HONEY_OFF = "Honey Drops are switched off on the Hive for now. Everything there is free or a swap.";
/** Said to whoever tries to sell or to pay. */
export const HONEY_OFF_NO = "Honey Drops are switched off on the Hive for now, so nothing there can have a price. Make it free, or say what you'd take or give in return.";

/**
 * The most Honey Drops that can leave one wallet for the Hive in a day, and in thirty days. Counted by the counter,
 * so it holds for BeeZilla, a linked computer and every key for another agent together, whatever anybody said yes to.
 * `key`: how many of them one such key can take out in thirty days. What its agent asks its person first is up to that agent.
 */
const MOST = { day: 100, month: 500, key: 100 };
export function honeyMost(env: Env = process.env): { day: number; month: number; key: number } {
  const said = (v: string | undefined, or: number) => (/^\d{1,6}$/.test((v ?? "").trim()) ? Number(v) : or);
  return { day: said(env.BZ_HIVE_HONEY_A_DAY, MOST.day), month: said(env.BZ_HIVE_HONEY_A_MONTH, MOST.month), key: said(env.BZ_HIVE_HONEY_A_KEY, MOST.key) };
}
