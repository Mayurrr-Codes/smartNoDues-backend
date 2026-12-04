import mongoose from 'mongoose';
import { env } from './env.js';

let transactionsSupported = false;

export const isTransactionSupported = () => transactionsSupported;

export const connectDB = async () => {
  try {
    const conn = await mongoose.connect(env.mongoUri);
    console.log(`MongoDB connected: ${conn.connection.host}/${conn.connection.name}`);

    // Detect if deployment supports multi-document transactions (replica set / mongos)
    try {
      const admin = conn.connection.db.admin();
      const hello = await admin.command({ hello: 1 });
      transactionsSupported = Boolean(hello.setName || hello.msg === 'isdbgrid');
    } catch {
      transactionsSupported = false;
    }

    return conn;
  } catch (error) {
    console.error('MongoDB connection error:', error.message);
    process.exit(1);
  }
};

/**
 * Runs an operation inside a MongoDB transaction when supported (replica set),
 * or executes directly on standalone MongoDB without crashing.
 */
export const runWithOptionalTransaction = async (work) => {
  if (!transactionsSupported) {
    return work(null);
  }
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
};
