function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}

export async function onRequest({ request }) {
  if (request.method === "GET" || request.method === "HEAD") {
    return json({ ok: true, requests: [], mode: "edge" }, 200);
  }
  if (request.method === "POST") {
    let body = null;
    try {
      body = await request.json();
    } catch {
      body = null;
    }
    const title = String(body?.title || "").trim().slice(0, 140);
    if (title.length < 2) {
      return json({ ok: false, error: "Title must be at least 2 characters." }, 400);
    }
    const type = String(body?.type || "MOVIE").trim().toUpperCase().slice(0, 20) || "MOVIE";
    const language = String(body?.language || "Any").trim().slice(0, 40) || "Any";
    const notes = String(body?.notes || "").trim().slice(0, 400);
    return json(
      {
        ok: true,
        mode: "edge",
        request: {
          id: `req-${Date.now().toString(36)}`,
          title,
          type,
          language,
          notes,
          status: "RECEIVED",
          createdAt: new Date().toISOString()
        }
      },
      201
    );
  }
  return json({ ok: false, error: "Method not allowed" }, 405);
}
