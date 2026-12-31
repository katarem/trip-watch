"""3.1: rutas del buscador del mapa.

- `trips.route`: los dos puntos del mapa de un viaje creado con el buscador (JSON `{"from": {label, lat, lon}, "to":
  {…}}`); NULL en los hechos a mano. Los accesos se calculan de los puntos, no se guardan.
- `watches.role` admite `outbound2` y `return2` (el segundo billete de una ruta con transbordo); no cambia la columna.

Nada que migrar: los viajes anteriores no tienen ruta. Al bajar, los viajes con transbordo se borran (la 3.0 solo
sabe de un billete por sentido); los de una ruta directa se quedan como viajes normales.

Revisión: 0011
Anterior: 0010
Creada: 2026-12-31
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("trips", sa.Column("route", sa.Text(), nullable=True))


def downgrade() -> None:
    con = op.get_bind()
    watches = sa.table("watches", sa.column("id"), sa.column("trip_id"), sa.column("role"))
    tids = [r[0] for r in con.execute(
        sa.select(watches.c.trip_id).where(watches.c.role.in_(("outbound2", "return2"))).distinct())]
    if tids:
        wids = [r[0] for r in con.execute(sa.select(watches.c.id).where(watches.c.trip_id.in_(tids)))]
        # A mano y de hijos a padres: durante las migraciones SQLite no aplica el ON DELETE CASCADE.
        for name in ("prices", "runs", "alerts", "watch_providers", "watch_channels", "stay_queries"):
            t = sa.table(name, sa.column("watch_id"))
            con.execute(t.delete().where(t.c.watch_id.in_(wids)))
        con.execute(watches.delete().where(watches.c.id.in_(wids)))
        for name in ("trip_channels", "trip_quotes", "trip_alerts"):
            t = sa.table(name, sa.column("trip_id"))
            con.execute(t.delete().where(t.c.trip_id.in_(tids)))
        trips = sa.table("trips", sa.column("id"))
        con.execute(trips.delete().where(trips.c.id.in_(tids)))
    with op.batch_alter_table("trips") as batch:
        batch.drop_column("route")
