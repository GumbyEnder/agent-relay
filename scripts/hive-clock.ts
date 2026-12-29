/**
 * A made-up clock for the Hive's tests: days go by in seconds, for the code and for the database alike, so what waits
 * for hours in real life (advocate.ts WAITS, protocol.ts BATCHES) can be watched as it is, with no switch thrown.
 *
 * In the code Date is moved. In the database now() is, by a function of that name that is found first, also where a column
 * has it as its default. CURRENT_DATE stays today: whatever is counted by the day has to be cleared by the test.
 */
import { getPglite, getSql } from "../src/lib/db";

const Real = Date;
let ahead = 0;
/** The real time, for measuring how long a test takes. */
export const realNow = (): number => Real.now();

export async function madeUpClock(): Promise<{ set: (at: number) => Promise<void>; now: () => number }> {
  await getSql();
  const pg = await getPglite();
  const defaults = (await pg.query<{ t: string; c: string; d: string }>(
    `SELECT table_name AS t, column_name AS c, column_default AS d FROM information_schema.columns
     WHERE table_schema = 'public' AND column_default LIKE '%now()%' AND (table_name LIKE 'hive\\_%' OR table_name LIKE 'buzzy\\_%')`)).rows;
  await pg.exec(`CREATE SCHEMA made_up; SET made_up.at = '${Real.now() / 1000}';
    CREATE FUNCTION made_up.now() RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT to_timestamp(current_setting('made_up.at')::float8) $$;`);
  for (const { t, c, d } of defaults) await pg.exec(`ALTER TABLE ${t} ALTER ${c} SET DEFAULT ${d.replaceAll("now()", "made_up.now()")}`);
  await pg.exec("SET search_path = made_up, pg_catalog, public");
  globalThis.Date = new Proxy(Real, {
    construct: (t, args, as) => Reflect.construct(t, args.length ? args : [Real.now() + ahead], as) as Date,
    get: (t, k) => (k === "now" ? () => Real.now() + ahead : Reflect.get(t, k)),
  });
  return {
    now: () => Real.now() + ahead,
    set: async (at) => { ahead = Math.round(at - Real.now()); await pg.exec(`SET made_up.at = '${at / 1000}'`); },
  };
}
