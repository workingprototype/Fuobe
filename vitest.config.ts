import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      "server-only": path.resolve(__dirname, "tests/stubs/server-only.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Every temp file of a run goes in one folder of its own, removed when the run ends (tests/setup/temp-root.ts).
    // Tests make their folders with tempDir() from tests/helpers/temp-dir.ts, which removes each after its file.
    globalSetup: ["tests/setup/temp-root.ts"],
    // Local LLM servers on this machine (LM Studio on :1234, Unsloth Studio on :8888) stay out of the
    // tests: Automatic would find them. Tests that need one start a stand-in and point Settings at it.
    // Hosted LLM keys from this machine's environment stay out too, so no test reaches a real provider: tests that need
    // one set a key in Settings and point the provider at a stand-in (FUOBE_LLM_TEST_BASE).
    env: {
      LMSTUDIO_URL: "http://127.0.0.1:9",
      // No 3D previews drawn in the background of other tests (tests/preview3d.test.ts turns them on for its own).
      FUOBE_PREVIEWS_3D: "0",
      UNSLOTH_URL: "http://127.0.0.1:9",
      // No linked Fuobe unless a test names one: no test asks another server for anything.
      FUOBE_REMOTE_URL: "",
      ...Object.fromEntries(
        [
          "OPENAI_API_KEY",
          "GEMINI_API_KEY",
          "XAI_API_KEY",
          "FUOBE_META_API_KEY",
          "MISTRAL_API_KEY",
          "CO_API_KEY",
          "COHERE_API_KEY",
          "DEEPSEEK_API_KEY",
          "MOONSHOT_API_KEY",
          "ZAI_API_KEY",
          "ZHIPUAI_API_KEY",
          "DASHSCOPE_API_KEY",
          "MINIMAX_API_KEY",
          "OPENROUTER_API_KEY",
          "GROQ_API_KEY",
          "CEREBRAS_API_KEY",
          "TOGETHER_API_KEY",
          "FIREWORKS_API_KEY",
          "FUOBE_HF_TOKEN",
          "FUOBE_LLM_TEST_BASE",
          // Continue with Google or GitHub: off unless a test sets them (tests/oauth-signin.test.ts).
          "FUOBE_OAUTH_GOOGLE_ID",
          "FUOBE_OAUTH_GOOGLE_SECRET",
          "FUOBE_OAUTH_GITHUB_ID",
          "FUOBE_OAUTH_GITHUB_SECRET",
        ].map((k) => [k, ""]),
      ),
    },
  },
});
