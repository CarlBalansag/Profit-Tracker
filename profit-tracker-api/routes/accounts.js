const express = require('express');
const { recordServerError } = require('../services/errorReports');
const router = express.Router();
const prisma = require('../prisma');
const { validateBody } = require('../middleware/validate');
const { account, updateAccount } = require('../validation/schemas');
const { requireOwned } = require('../services/ownership');
const activityLog = require('../services/activityLog');
const { withExactFields, MAPPINGS } = require('../services/decimalRead');

const isAuthenticated = (req, res, next) => {
  if (req.user) return next();
  res.status(401).json({ message: 'Unauthorized' });
};

// Task 8 read cutover: an account's nested platform carries fee_pct/fee_pct_decimal.
const exactAccount = (account) => {
  if (!account) return account;
  const result = { ...account };
  if (result.platform) result.platform = withExactFields(result.platform, MAPPINGS.platform);
  return result;
};

// CREATE: Add a new account
router.post('/', isAuthenticated, validateBody(account), async (req, res, next) => {
  try {
    const { platform_id, name, email, username, status, notes } = req.body;

    if (!platform_id || !name) {
      return res.status(400).json({ error: 'Platform ID and Account Name are required' });
    }
    await requireOwned('platform', platform_id, req.user.id, 'Platform');

    const { result: account, activity } = await prisma.$transaction((tx) => activityLog.trackSetupChange(tx, req.user.id, {
      action: 'create', recordType: 'account',
    }, () => tx.account.create({
      data: {
        user_id: req.user.id,
        platform_id,
        name,
        email:    email    || null,
        username: username || null,
        status:   status   || 'Active',
        notes:    notes    || null,
      }
    })));

    res.status(201).json({ ...account, activity_id: activity?.id ?? null });
  } catch (error) {
    console.error('Error creating account:', error);
    next(error);
  }
});

// READ: Get all accounts for the authenticated user
router.get('/', isAuthenticated, async (req, res, next) => {
  try {
    const accounts = await prisma.account.findMany({
      where: { user_id: req.user.id },
      include: { platform: true },
    });
    res.json(accounts.map(exactAccount));
  } catch (error) {
    console.error('Error fetching accounts:', error);
    recordServerError(error, req);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// UPDATE: Edit an account
router.put('/:id', isAuthenticated, validateBody(updateAccount), async (req, res, next) => {
  try {
    const existing = await prisma.account.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Not found' });
    }

    const { name, email, username, status, notes } = req.body;
    const { result: account, activity } = await prisma.$transaction((tx) => activityLog.trackSetupChange(tx, req.user.id, {
      action: 'edit', recordType: 'account', id: req.params.id,
    }, () => tx.account.update({
      where: { id: req.params.id },
      data: {
        name:     name     ?? existing.name,
        email:    email    !== undefined ? email : existing.email,
        username: username !== undefined ? username : existing.username,
        status:   status   ?? existing.status,
        notes:    notes    !== undefined ? notes : existing.notes,
      }
    })));
    res.json({ ...account, activity_id: activity?.id ?? null });
  } catch (error) {
    console.error('Error updating account:', error);
    recordServerError(error, req);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

// DELETE: Remove an account
router.delete('/:id', isAuthenticated, async (req, res, next) => {
  try {
    const existing = await prisma.account.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.user_id !== req.user.id) {
      return res.status(404).json({ error: 'Not found' });
    }

    // Purchases made on this account lose the link; logged for undo.
    await prisma.$transaction((tx) => activityLog.trackSetupChange(tx, req.user.id, {
      action: 'delete', recordType: 'account', id: req.params.id,
    }, () => tx.account.delete({ where: { id: req.params.id } })));
    res.status(204).send();
  } catch (error) {
    console.error('Error deleting account:', error);
    recordServerError(error, req);
    res.status(500).json({ error: 'Internal Server Error' });
  }
});

module.exports = router;
