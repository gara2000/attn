import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          include: ["test/**/*.test.ts"],
          // Running the tests never shows a notification; the notification tests set the variable themselves.
          // Every daemon a test starts serves its page on a free port, never on the developer's 4747.
          env: { SWITCH_NOTIFY: "off", SWITCH_PORT: "0" },
        },
      },
      {
        plugins: [react()],
        test: { name: "web", include: ["web/**/*.test.tsx"], environment: "jsdom" },
      },
    ],
  },
});
