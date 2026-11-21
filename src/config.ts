// Settings that come from the environment (.env or the command line).

// Which Claude model to use. Set MODEL to try another one, e.g.
//   npm run test:sonnet     (see package.json)
// If MODEL is not set, Haiku is used.
export const MODEL = process.env.MODEL || "claude-haiku-5-5";
