-- Add website work to a SQLite database created by the reporting-only Operator.
BEGIN IMMEDIATE;

ALTER TABLE "OperatorWork" ADD COLUMN "websiteBrief" TEXT;
ALTER TABLE "OperatorWork" ADD COLUMN "websiteJobId" TEXT;

CREATE UNIQUE INDEX "OperatorWork_websiteJobId_key" ON "OperatorWork"("websiteJobId");

COMMIT;
