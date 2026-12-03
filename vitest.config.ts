import { configDefaults, defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config";

const postgresTests = [
  "server/tests/**/*.integration.test.ts",
  "server/repositories/home-base-repository.test.ts",
  "server/routes/everyday-fragments.test.ts",
  "server/routes/home-bases.test.ts",
];

export default mergeConfig(viteConfig, defineConfig({
  test: {
    // Keep a fresh process for each file that uses the shared test database.
    poolOptions: { forks: { minForks: 1, maxForks: 1 } },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          pool: "threads",
          exclude: [...configDefaults.exclude, ...postgresTests],
        },
      },
      {
        extends: true,
        test: { name: "postgres", pool: "forks", include: postgresTests },
      },
    ],
  },
}));
