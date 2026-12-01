import { createClient } from '@supabase/supabase-js';
import mongoose from 'mongoose';

let dbMode = 'in-memory';
let supabaseClient = null;

export async function connectDatabase() {
  const supabaseUrl = process.env.SUPABASE_URL?.trim();
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (supabaseUrl && supabaseKey) {
    try {
      supabaseClient = createClient(supabaseUrl, supabaseKey, {
        auth: { persistSession: false },
      });
      const { error } = await supabaseClient.from('cloud_resources').select('id').limit(1);
      if (error) {
        throw error;
      }
      dbMode = 'supabase';
      console.log('[DB] Connected to Supabase PostgreSQL successfully.');
      return dbMode;
    } catch (error) {
      console.warn(
        '[DB] Supabase connection check failed (did you run schema.sql?), falling back:',
        error.message
      );
      supabaseClient = null;
    }
  }

  const mongoUri = process.env.MONGO_URI?.trim();
  if (mongoUri) {
    try {
      // Fail fast (default is 30s) so a bad URI doesn't stall startup / health checks.
      await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
      dbMode = 'mongodb';
      console.log('[DB] Connected to MongoDB successfully.');
      return dbMode;
    } catch (error) {
      console.warn('[DB] MongoDB connection failed, falling back to In-Memory Store:', error.message);
    }
  }

  dbMode = 'in-memory';
  console.log('[DB] Running in In-Memory Store mode (set SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY in .env).');
  return dbMode;
}

export function getDatabaseMode() {
  return dbMode;
}

export function isDatabaseConnected() {
  return dbMode !== 'in-memory';
}

export function getSupabaseClient() {
  return supabaseClient;
}
