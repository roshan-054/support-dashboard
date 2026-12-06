// Just enough of Deno's globals to type-check the Supabase function with tsc (Supabase runs it on Deno).
declare namespace Deno {
  const env: { get(key: string): string | undefined };
  function serve(handler: (req: Request) => Response | Promise<Response>): unknown;
}
