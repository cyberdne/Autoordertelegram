const winston = require('winston');
const dayjs = require('dayjs');
const path = require('path');
const fs = require('fs');

// Ensure logs directory exists
const logDir = path.join(process.cwd(), 'logs');
if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir);
}

const emoji = {
    info: 'ℹ️',
    success: '✅',
    warn: '⚠️',
    error: '❌',
    debug: '🐛',
};

// Custom format for logs
const customFormat = winston.format.printf(({ level, message, timestamp, ...metadata }) => {
    let icon = emoji[level] || '';
    let msg = `${timestamp} ${icon} [${level.toUpperCase()}]: ${message}`;
    if (Object.keys(metadata).length > 0) {
        msg += ` ${JSON.stringify(metadata)}`;
    }
    return msg;
});

// Create different transports
const transports = [
    // Console logging with colors
    new winston.transports.Console({
        format: winston.format.combine(
            winston.format.colorize(),
            winston.format.simple()
        )
    }),
    
    // Error logs
    new winston.transports.File({
        filename: path.join(logDir, 'error.log'),
        level: 'error',
        maxsize: 5242880, // 5MB
        maxFiles: 5
    }),
    
    // Combined logs
    new winston.transports.File({
        filename: path.join(logDir, 'combined.log'),
        maxsize: 10485760, // 10MB
        maxFiles: 5
    }),

    // Transaction logs
    new winston.transports.File({
        filename: path.join(logDir, 'transactions.log'),
        level: 'info',
        maxsize: 10485760, // 10MB
        maxFiles: 10
    })
];

// Create the logger
const logger = winston.createLogger({
    level: process.env.LOG_LEVEL || 'info',
    format: winston.format.combine(
        winston.format.timestamp({
            format: () => dayjs().format('YYYY-MM-DD HH:mm:ss')
        }),
        winston.format.errors({ stack: true }),
        winston.format.splat(),
        customFormat
    ),
    transports,
    exceptionHandlers: [
        new winston.transports.File({
            filename: path.join(logDir, 'exceptions.log')
        })
    ],
    rejectionHandlers: [
        new winston.transports.File({
            filename: path.join(logDir, 'rejections.log')
        })
    ]
});

// Add success level
logger.success = (message) => logger.info(`${emoji.success} ${message}`);

// Log rotation and cleanup
const cleanOldLogs = () => {
    const maxAge = Number(process.env.LOG_RETENTION_DAYS) || 30;
    const now = Date.now();
    
    fs.readdir(logDir, (err, files) => {
        if (err) return;
        
        files.forEach(file => {
            const filePath = path.join(logDir, file);
            fs.stat(filePath, (err, stats) => {
                if (err) return;
                
                const days = (now - stats.mtime.getTime()) / (1000 * 60 * 60 * 24);
                if (days > maxAge) {
                    fs.unlink(filePath, () => {});
                }
            });
        });
    });
};

// Run cleanup daily
setInterval(cleanOldLogs, 24 * 60 * 60 * 1000);

// Add Telegram notification for critical errors
if (process.env.ERROR_NOTIFICATION_CHANNEL) {
    const { Telegram } = require('telegraf');
    const telegram = new Telegram(process.env.BOT_NOTIF_TOKEN);
    
    logger.on('error', async (error) => {
        try {
            await telegram.sendMessage(
                process.env.ERROR_NOTIFICATION_CHANNEL,
                `🚨 Critical Error:\n${error.message}\n\nStack: ${error.stack || 'No stack trace'}`
            );
        } catch (e) {
            console.error('Failed to send error notification:', e);
        }
    });
}

module.exports = logger;
