"""add decision_trace to scanner decisions

Revision ID: 20260415_0010
Revises: 20260412_0009
Create Date: 2026-04-15 10:15:00
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision = "20260415_0010"
down_revision = "20260412_0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "scanner_decisions",
        sa.Column("decision_trace", sa.Text(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("scanner_decisions", "decision_trace")
