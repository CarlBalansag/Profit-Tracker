const { PrismaClient } = require('@prisma/client');
const { withConnectTimeout } = require('./services/databaseConnection');

const url = withConnectTimeout(process.env.DATABASE_URL);

// Single shared instance — never create PrismaClient anywhere else
const prisma = url ? new PrismaClient({ datasources: { db: { url } } }) : new PrismaClient();

module.exports = prisma;
