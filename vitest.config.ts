import { defineConfig } from "vitest/config";

export default defineConfig({
  // Running the tests never shows a notification; the notification tests set the variable themselves.
  test: { env: { SWITCH_NOTIFY: "off" } },
});
