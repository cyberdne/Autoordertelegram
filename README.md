AutoOrderTelegram

Telegram Auto Order Bot (3 bots) - Node.js (Termux-ready)

This project provides a Termux-friendly Node.js Telegram bot system with three bots:

- Main bot: user-facing for ordering, top-up, history, and chat request
- Notifier bot: sends promotions/price updates/maintenance messages and provides admin product controls
- Chat bot: relays approved live chat between user and admin

Quick setup
1. Copy `.env.example` to `.env` and fill tokens/keys and `ADMINS` with numeric Telegram IDs.
2. Install dependencies: `npm install`
3. Start: `npm start`

Termux-specific notes
- Use Node.js v20+ recommended on Termux (install via pkg or nvm)
- This project uses a JSON DB at `data/db.json` (no sqlite)
- Keep bot tokens and API keys private. The `.env.example` leaves them blank intentionally.

Environment Configuration (.env)

1. Bot Configuration
- BOT_MAIN_TOKEN - Main bot token from @BotFather
- BOT_NOTIF_TOKEN - Notifier bot token from @BotFather
- BOT_CHAT_TOKEN - Chat bot token from @BotFather
- ADMINS - Comma-separated admin Telegram IDs

2. Server Settings
- NODE_ENV - Environment (production/development)
- WEBHOOK_PORT - Webhook server port (default: 3000)
- WEBHOOK_URL - Public webhook URL for payment callbacks

3. Payment Gateways
- PAYMENT_GATEWAY - Default gateway (xendit/midtrans/tripay/orderkuota)
- XENDIT_API_KEY - Xendit integration
- MIDTRANS_SERVER_KEY, MIDTRANS_CLIENT_KEY - Midtrans integration
- TRIPAY_API_KEY, TRIPAY_PRIVATE_KEY - Tripay integration
- ORDERKUOTA_API_KEY - OrderKuota integration

4. Business Settings
- MIN_TOPUP_AMOUNT - Minimum topup amount (default: 5000)
- DEFAULT_PROFIT_MARGIN - Default profit margin % (default: 10)
- PAYER_EMAIL - Default invoice email

5. Features & Security
- ENABLE_CHAT - Enable/disable chat feature
- ENABLE_ONLINE_PAYMENT - Enable/disable online payment
- ENABLE_MANUAL_PAYMENT - Enable/disable manual payment
- ENABLE_AUTO_CONFIRM - Enable auto payment confirmation
- WEBHOOK_SECRET - Webhook signature verification
- API_RATE_LIMIT - API rate limit per minute

6. Provider Integration
- PROVIDER_API_URL - Provider API base URL
- PROVIDER_API_KEY - Provider API key

7. Notifications
- LOG_CHANNEL - Telegram channel ID for logging
- NOTIFICATION_DELAY - Delay between notifications

All settings can be configured either through environment variables or using admin commands in the notifier bot. Environment variables take precedence over database settings.

Admin commands (use notifier bot as admin controller)
- `/addproduct id|name|price|category` - add and publish a product
- `/setprofit <percent>` - set site-wide profit margin and apply to all products
- `/sendpromo <message>` - send a promo message to all registered users

Files of interest
- `src/index.js` - app entrypoint (starts bots if tokens present)
- `src/bots/mainBot.js` - main user bot logic
- `src/bots/notifBot.js` - notifier/admin bot logic
- `src/bots/chatBot.js` - chat relay bot
- `src/db.js` - simple JSON DB helper
- `src/logger.js` - ANSI-colored logger for Termux

Usage
- Fill tokens and admin IDs in `.env`, then run `npm start`.

If you want, I can continue by implementing payment gateway integrations, advanced product API sync, and more polished UI/UX for inline keyboards.
