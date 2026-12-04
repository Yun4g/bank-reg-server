import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '../generated/prisma/client';

export type Db = PrismaClient;

export type Tx = Prisma.TransactionClient;


export const DB = Symbol('DB');

export function createDb(connectionString: string): Db {
  return new PrismaClient({ 
    adapter: new PrismaPg({ connectionString, max: 10 })
   });
}
