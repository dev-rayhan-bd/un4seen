import express, { Application, Request, Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'path';
import router from './app/routes/index';
import globalErrorHandler from './app/middleware/globalErrorHandler';
import notFound from './app/middleware/notFound';
import morgan from 'morgan';
// import { stripeWebhookHandler } from './app/webhook/webhook.stripe';

import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import mongoSanitizeMiddleware from './app/middleware/mongosanitize';
const app: Application = express();



// --- HIGH SECURITY MIDDLEWARES ---
app.use(helmet()); // HTTP headers security
app.use(mongoSanitizeMiddleware);// NoSQL injection protection (e.g: email: {"$gt": ""})

// --- RATE LIMITING ---
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, //14 minutes
  max: 100,
  message: 'Too many requests from this IP, please try again after 15 minutes',
  standardHeaders: true, 
  legacyHeaders: false, 
  // Shopify sends many webhooks from few addresses. They are checked by signature instead.
  skip: (req) => req.originalUrl.split('?')[0] === '/api/v1/shopify/webhook/order-update',
});
app.use('/api', limiter); 

app.use(express.json({ 
  limit: '500kb',
  verify: (req: any, res, buf) => {
    req.rawBody = buf;
  }
})); // Body size limit 500kb to support up to 50,000 characters text content safely while preventing DoS attacks

// Now apply JSON parser for all other routes
// app.use(express.json());
app.use(cookieParser());
app.set('trust proxy', 1);
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));
app.use(
  cors({
    origin: [
      'http://10.10.20.13:5000',
      'http://10.10.20.13:3000',
      'http://localhost:5175',
      'http://localhost:5173',
      'http://localhost:5174',
      'http://localhost:3000',
      'http://localhost:5173',
      'https://jam-dashboard-two.vercel.app',
      'http://13.238.237.114',
      'https://dashboard.un4seenworld.com'
    ],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    credentials: true,
  })
);

// Stripe needs raw body for signature verification
// app.post(
//   '/webhook/stripe',
//   express.raw({ type: 'application/json' }),
//   stripeWebhookHandler
// );




app.use(morgan('dev'));
app.use('/api/v1', router);

app.get('/', (req: Request, res: Response) => {
  res.send('UN4SEEN SYNDICATE API - Server is Breathing...');
});

app.use(globalErrorHandler);
app.use(notFound);

export default app;