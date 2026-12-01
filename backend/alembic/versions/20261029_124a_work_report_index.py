"""work_report_index for 1.2.4.a page reporting loop

Revision ID: 20261029_124a_work_report
Revises: 20260522_122h_kb_tasks_worker
Create Date: 2026-10-29
"""

from __future__ import annotations

from alembic import op


revision = "20261029_124a_work_report"
down_revision = "20260522_122h_kb_tasks_worker"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS work_report_index (
            report_id TEXT PRIMARY KEY,
            tenant_id TEXT NOT NULL,
            doc_id TEXT,
            owner_username TEXT NOT NULL,
            report_kind TEXT NOT NULL,
            period TEXT NOT NULL DEFAULT '',
            department_id TEXT,
            status TEXT NOT NULL DEFAULT 'draft',
            title TEXT NOT NULL DEFAULT '',
            body_md TEXT NOT NULL DEFAULT '',
            submitted_at TIMESTAMP,
            submitted_by TEXT,
            feishu_document_id TEXT,
            feishu_url TEXT,
            feishu_sync_status TEXT,
            finalized_at TIMESTAMP,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_work_report_index_tenant_owner
        ON work_report_index (tenant_id, owner_username, created_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS ix_work_report_index_tenant_status
        ON work_report_index (tenant_id, status, report_kind)
        """
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_work_report_index_tenant_status")
    op.execute("DROP INDEX IF EXISTS ix_work_report_index_tenant_owner")
    op.execute("DROP TABLE IF EXISTS work_report_index")
