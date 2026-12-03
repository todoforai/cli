import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import {
  bridgeProfile,
  bridgeEnv,
  bridgeRunArgs,
  bridgeLoginArgs,
  bridgeWhoamiArgs,
  bridgeDeviceId,
  setExplicitBridgeProfile,
} from "./ensure-bridge";

const PROD = "https://api.todofor.ai";
const LOCAL = "http://localhost:4000";
const CUSTOM = "https://staging.example.com";

const ENV_KEYS = ["TODOFORAI_PROFILE", "TODOFORAI_DEVICE_ID", "TODOFORAI_API_URL", "API_URL"] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  setExplicitBridgeProfile(undefined);
});

afterEach(() => {
  setExplicitBridgeProfile(undefined);
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("ensure-bridge multi-profile support", () => {
  it("uses default (no --profile) for prod and dev for localhost when no profile is set", () => {
    expect(bridgeProfile(PROD)).toBeNull();
    expect(bridgeRunArgs(PROD)).toEqual([]);
    expect(bridgeLoginArgs(PROD)).toEqual(["login"]);
    expect(bridgeWhoamiArgs(PROD)).toEqual(["whoami"]);

    expect(bridgeProfile(LOCAL)).toBe("dev");
    expect(bridgeRunArgs(LOCAL)).toEqual(["--host", "localhost", "--port", "4000", "--profile", "dev"]);
    expect(bridgeLoginArgs(LOCAL)).toEqual(["login", "--host", "localhost", "--profile", "dev"]);
    expect(bridgeWhoamiArgs(LOCAL)).toEqual(["whoami", "--profile", "dev"]);
  });

  it("carries TODOFORAI_PROFILE onto prod bridge args (run, login, whoami)", () => {
    process.env.TODOFORAI_PROFILE = "six";
    process.env.TODOFORAI_API_URL = PROD;
    expect(bridgeProfile(PROD)).toBe("six");
    expect(bridgeRunArgs(PROD)).toEqual(["--profile", "six"]);
    expect(bridgeLoginArgs(PROD)).toEqual(["login", "--profile", "six"]);
    expect(bridgeWhoamiArgs(PROD)).toEqual(["whoami", "--profile", "six"]);
  });

  it("ignores inherited prod TODOFORAI_PROFILE when targeting localhost or another backend", () => {
    process.env.TODOFORAI_PROFILE = "six";
    process.env.TODOFORAI_API_URL = PROD;
    expect(bridgeProfile(LOCAL)).toBe("dev");
    expect(bridgeProfile(CUSTOM)).toBe("api_staging_example_com");
  });

  it("explicit --profile wins over localhost default", () => {
    setExplicitBridgeProfile("dev2");
    expect(bridgeProfile(LOCAL)).toBe("dev2");
    expect(bridgeRunArgs(LOCAL)).toEqual(["--host", "localhost", "--port", "4000", "--profile", "dev2"]);
  });

  it("bridgeDeviceId prefers TODOFORAI_DEVICE_ID for the same backend when not overridden by --profile", () => {
    process.env.TODOFORAI_DEVICE_ID = "b703e632-c5c4-462c-a16e-f7639b663d9f";
    process.env.TODOFORAI_API_URL = PROD;
    expect(bridgeDeviceId(PROD)).toBe("b703e632-c5c4-462c-a16e-f7639b663d9f");
  });
});

it("bridgeEnv strips the enclosing bridge's identity", () => {
  const env = bridgeEnv({ TODOFORAI_PROFILE: "dev", TODOFORAI_DEVICE_ID: "x", PATH: "/bin" });
  expect(env).toEqual({ PATH: "/bin" });
});
