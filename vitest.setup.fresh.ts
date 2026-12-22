// Fresh reads `Deno.env` while its modules load. Node has no `Deno` global.
Object.defineProperty(globalThis, 'Deno', {
  configurable: true,
  value: { env: { get: (): undefined => undefined } },
});
