import { start } from "./server/index.js";

const port = Number(process.env.PORT || 47831);
const running = await start(port);

export default running.server;
