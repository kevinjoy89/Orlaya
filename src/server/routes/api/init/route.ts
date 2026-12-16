// This API route is called automatically to initialize app.
// The body is bytes on purpose: Node's fetch default would stamp a
// text/plain content-type on a string body, while the baseline wire format
// carries none.
export async function GET() {
  return new Response(new TextEncoder().encode("Initialized"), { status: 200 });
}
