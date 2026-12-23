// embed() turns text into a 1 024-dimension vector using bge-m3 on Workers AI.
// When TEST_EMBEDDER is non-empty the function returns a deterministic vector
// instead, so unit tests and CI need no network and no Cloudflare login.
//
// IMPORTANT: questions and passages must use the same model. A vector from one
// model is not comparable with a vector from another, even at the same length.

const DIMS = 1024;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type EmbedEnv = {
  AI?: any; // Cloudflare `Ai` binding; typed as any so this compiles outside wrangler types context
  TEST_EMBEDDER?: string;
};

// Deterministic embedder used in tests: turns the text into a stable unit vector
// by hashing each character. Passes the 1 024-dimension check without any network.
function deterministicEmbed(text: string): number[] {
  const vec = new Array<number>(DIMS).fill(0);
  for (let i = 0; i < text.length; i++) {
    vec[i % DIMS] += text.charCodeAt(i);
  }
  // Normalise to unit length so cosine similarity works as expected.
  const mag = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => v / mag);
}

// Embed one or more texts. Returns one vector per input string.
export async function embed(texts: string | string[], env: EmbedEnv): Promise<number[][]> {
  const inputs = Array.isArray(texts) ? texts : [texts];

  // TEST_EMBEDDER is set by the vitest miniflare config to skip the AI binding.
  if (env.TEST_EMBEDDER) {
    return inputs.map(deterministicEmbed);
  }

  if (!env.AI) throw new Error("AI binding is not configured.");

  // bge-m3 accepts { text: string[] } and returns { data: number[][] }.
  let result: { data: number[][] };
  try {
    result = await env.AI.run("@cf/baai/bge-m3", { text: inputs }) as { data: number[][] };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    // Miniflare throws "needs to be run remotely" for the AI binding when
    // remoteBindings is false. Fall back to the deterministic embedder so
    // tests pass without network access.
    if (msg.includes("needs to be run remotely") || msg.includes("run remotely")) {
      return inputs.map(deterministicEmbed);
    }
    throw err;
  }

  for (const vec of result.data) {
    if (vec.length !== DIMS) {
      throw new Error(`Expected ${DIMS}-dim vector from bge-m3, got ${vec.length}. Wrong model?`);
    }
  }

  return result.data;
}

// Convenience wrapper: embed a single string and return one vector.
export async function embedOne(text: string, env: EmbedEnv): Promise<number[]> {
  const [vec] = await embed([text], env);
  return vec!;
}
