"""user_preferences: account-level UI preferences (theme)

Revision ID: 20261216_125a_user_prefs
Revises: 20261029_124a_work_report
Create Date: 2026-12-16
"""

from __future__ import annotations

from alembic import op


revision = "20261216_125a_user_prefs"
down_revision = "20261029_124a_work_report"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS user_preferences (
            username TEXT PRIMARY KEY,
            theme TEXT,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS user_preferences")
