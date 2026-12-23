-- Add approval-history actions used when a rider is reactivated to a
-- non-approved status, or when licence or motorcycle review changes the
-- derived account status. This migration only extends the enum so a later
-- migration can use the new values inside one transaction.

ALTER TYPE "rider_approval_audit_action" ADD VALUE 'REACTIVATE';
ALTER TYPE "rider_approval_audit_action" ADD VALUE 'STATUS_SYNC';
