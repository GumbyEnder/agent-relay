/** What the running app says about its web search (one line of "What BeeZilla can do"). */
export async function searchStatus(rt) {
  const res = await fetch(`http://${rt.host}:${rt.port}/api/buzzy/capabilities`, {
    headers: { authorization: `Bearer ${rt.token}` },
  });
  const search = (await res.json()).capabilities?.find((c) => c.id === "search") ?? {};
  return { available: search.ok === true, provider: search.provider ?? null, detail: search.detail };
}
