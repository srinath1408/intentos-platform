import 'dotenv/config';
import { createApp } from './app.js';
import { loadConfig } from './config/env.js';

const config = loadConfig();
const app = createApp({ config });

app.listen(config.PORT, () => {
  console.log(`IntentOS backend listening on port ${config.PORT} (Spree: ${config.SPREE_API_URL})`);
});
