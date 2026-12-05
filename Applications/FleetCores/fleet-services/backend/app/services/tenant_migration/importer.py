from sqlalchemy import Table, MetaData, Column, String, Integer, Float, Text, create_engine
from sqlalchemy.schema import CreateTable
from typing import List, Dict, Any

class TenantDataImporter:
    """
    Imports transformed data into a SQLite/D1 database.
    """
    def __init__(self, db_path: str):
        # We use sqlite directly or SQLAlchemy sync engine to represent D1
        self.db_path = db_path
        self.engine = create_engine(f"sqlite:///{db_path}")
        self._sqlite_tables: Dict[str, Table] = {}

    def prepare_schema(self, tables: Dict[str, Table]):
        """
        Creates a D1-compatible schema from SQLAlchemy definitions.
        Postgres-specific types are ignored or cast to generic variants by SQLite dialect.
        """
        metadata = MetaData()
        self._sqlite_tables.clear()
        
        with self.engine.begin() as conn:
            for name, table in tables.items():
                # We build a stripped-down Table for SQLite representation
                columns = []
                for col in table.columns:
                    # Map to generic types explicitly for D1 safety
                    col_type = col.type
                    col_type_str = str(col_type).upper()
                    
                    new_type = String()
                    if "INT" in col_type_str:
                        new_type = Integer()
                    elif "FLOAT" in col_type_str or "REAL" in col_type_str:
                        new_type = Float()
                    else:
                        # Fallback for UUID, JSONB, ENUM, TIMESTAMP -> TEXT
                        new_type = Text()
                        
                    columns.append(Column(col.name, new_type, primary_key=col.primary_key, nullable=col.nullable))
                    
                sqlite_table = Table(name, metadata, *columns)
                conn.execute(CreateTable(sqlite_table))
                self._sqlite_tables[name] = sqlite_table

    def get_table(self, table_name: str) -> Table:
        """Return a prepared destination table, rejecting unknown identifiers."""
        try:
            return self._sqlite_tables[table_name]
        except KeyError as exc:
            raise ValueError(f"Table {table_name!r} was not prepared for import") from exc

    def import_table(self, table_name: str, rows: List[Dict[str, Any]]):
        """
        Inserts transformed rows into the D1 database.
        """
        if not rows:
            return

        sqlite_table = self.get_table(table_name)
        columns = list(rows[0].keys())
        allowed_columns = {column.name for column in sqlite_table.columns}
        row_columns = set().union(*(row.keys() for row in rows))
        unexpected_columns = row_columns - allowed_columns
        if unexpected_columns:
            raise ValueError(
                f"Rows for {table_name!r} contain unknown columns: {sorted(unexpected_columns)}"
            )
        if any(set(row) != set(columns) for row in rows):
            raise ValueError(f"Rows for {table_name!r} do not have a consistent column set")

        # Exported rows normally contain every column. Normalize missing nullable
        # values so SQLAlchemy can safely execute one executemany statement.
        normalized_rows = [
            {column: row.get(column) for column in columns}
            for row in rows
        ]

        with self.engine.begin() as conn:
            # Table.insert() binds values and quotes identifiers. Never build an
            # INSERT string from table or column names supplied by a caller.
            conn.execute(sqlite_table.insert(), normalized_rows)
