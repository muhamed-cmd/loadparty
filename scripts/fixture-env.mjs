// Child processes get no hosted credentials, .env, production database or fleet overrides.
export function fixtureEnv(input=process.env) {
  const keys=['PATH','HOME','USER','TMPDIR','TMP','TEMP','SystemRoot','CI','PLAYWRIGHT_BROWSERS_PATH','PNPM_HOME'];
  return {
    ...Object.fromEntries(keys.filter(key=>input[key]).map(key=>[key,input[key]])),
    DOTENV_CONFIG_PATH:'/dev/null', NODE_ENV:'development', HOST:'127.0.0.1',
    ALLOW_PRIVATE_TARGETS:'true',ALLOW_ANONYMOUS_QUICK_TEST:'false',REQUIRE_DOMAIN_VERIFICATION:'false',
    PROBE_REGION:'local', PROBE_LOCAL:'false', DEV_AUTH:'true',
  };
}
