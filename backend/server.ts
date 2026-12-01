// Vercel detects this entrypoint by its Fastify import before src/app.ts.
import 'fastify';
import './src/server.js';
