import { gateway } from "./gateway.mjs";
gateway({
  upstream: process.env.APPEND_UPSTREAM,
  token: process.env.TRACE_TOKEN,
}).listen(Number(process.env.PORT || 8080), "0.0.0.0");
