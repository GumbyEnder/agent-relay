-- BZ026: retain the original Office output with the version it produced.
-- Uses the existing job artifact shape, in the same durable database on web and
-- desktop. Nullable for older/text-only versions: their lost bytes cannot be
-- reconstructed safely from the job's mutable latest file.
ALTER TABLE buzzy_document_versions ADD COLUMN IF NOT EXISTS artifact JSONB;
