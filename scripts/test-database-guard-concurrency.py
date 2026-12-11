"""Check schema/table DDL ordering with real sessions on disposable local Supabase."""
import os
import subprocess
import time
import uuid
from contextlib import contextmanager


port = os.environ.get('CAMPUSCLUTCH_TEST_DB_PORT', '54322')
if not port.isdigit() or not 1024 <= int(port) <= 65535:
    raise SystemExit('Invalid local test database port.')
PSQL = ['psql', '-XqAtw', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose',
        '-h', '127.0.0.1', '-p', port, '-U', 'postgres', '-d', 'postgres']
ENV = dict(os.environ, PGHOSTADDR='127.0.0.1', PGPASSWORD='postgres', PGCONNECT_TIMEOUT='5',
           PGOPTIONS='-c statement_timeout=20s -c idle_in_transaction_session_timeout=20s')
prefix = 'guard_ddl_' + uuid.uuid4().hex[:12]


def sql(query, check=True):
    result = subprocess.run(PSQL + ['-c', query], env=ENV, capture_output=True, text=True, timeout=25)
    if check and result.returncode:
        raise AssertionError(result.stderr)
    return result


@contextmanager
def session(name, *args):
    process = subprocess.Popen(PSQL + list(args), env=dict(ENV, PGAPPNAME=name),
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    try:
        yield process
    finally:
        if process.poll() is None:
            process.kill()
        process.communicate(timeout=5)


def wait_for(query, process):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        if sql(query).stdout.strip() == 't':
            return
        if process.poll() is not None:
            raise AssertionError('Session finished before expected synchronization: ' + process.stderr.read())
        time.sleep(.05)
    raise AssertionError('Timed out waiting for session: ' + query)


def hold(process, statements):
    process.stdin.write(statements + '; SELECT pg_current_snapshot();\n')
    process.stdin.flush()
    wait_for(f"""select exists(select from pg_stat_activity where application_name='{prefix}_first'
             and state='idle in transaction' and query='SELECT pg_current_snapshot();')""", process)


def run_in_commit_order(first, second):
    with session(prefix + '_first') as holder:
        hold(holder, 'begin isolation level read committed; ' + first)
        with session(prefix + '_second', '-c', 'begin isolation level read committed; ' + second + '; commit') as waiter:
            wait_for(f"""select exists(select from pg_stat_activity a, pg_stat_activity b
                     where a.application_name='{prefix}_first' and b.application_name='{prefix}_second'
                       and a.pid=any(pg_blocking_pids(b.pid)))""", waiter)
            _, error = holder.communicate('commit;\n', timeout=20)
            assert holder.returncode == 0, error
            _, error = waiter.communicate(timeout=20)
            assert waiter.returncode == 0, error


def check_read_committed(schema, rename_first):
    protected = schema + '_private'
    rename = f'alter schema {schema} rename to {protected}'
    create = f'create table {protected if rename_first else schema}.sample (id integer)'
    first, second = (rename, create) if rename_first else (create, rename)
    run_in_commit_order(first, second)
    sql(f'insert into {protected}.sample values (45)')
    denied = sql(f'truncate {protected}.sample', check=False)
    assert denied.returncode and f'42501: Clu database guard requires approval for truncate on {{{protected},sample}}' in denied.stderr, denied.stderr
    assert sql(f'select id from {protected}.sample').stdout.strip() == '45'


def check_drop_then_rename(schema, cascade):
    renamed = schema + '_private'
    if cascade:
        sql(f'create type {schema}.record_shape as (id integer); create table {schema}.sample of {schema}.record_shape')
        drop = f'drop type {schema}.record_shape cascade'
    else:
        sql(f'create table {schema}.sample (id integer)')
        drop = f'drop table {schema}.sample'
    oid = int(sql(f"select '{schema}.sample'::regclass::oid").stdout.strip())
    registry = f'select exists(select from migration_guard_private.protected_relations where relation_id={oid})'
    assert sql(registry).stdout.strip() == 't'
    approval = f"select migration_guard_private.authorize_change('drop table',array['{schema}','sample'],'Remove local CI fixture')"
    run_in_commit_order(f'{approval}; {drop}', f'alter schema {schema} rename to {renamed}')
    assert sql(f"select to_regclass('{renamed}.sample') is null").stdout.strip() == 't'
    assert sql(registry).stdout.strip() == 'f', 'A schema rename must not restore a dropped table registration'


def check_fixed_snapshot(schema, isolation):
    renamed = schema + '_private'
    denied = sql(f'begin isolation level {isolation}; alter schema {schema} rename to {renamed}', check=False)
    assert denied.returncode and '25001: Clu database guard requires READ COMMITTED' in denied.stderr, denied.stderr
    with session(prefix + '_first') as stale:
        hold(stale, f'begin isolation level {isolation}')
        sql(f'alter schema {schema} rename to {renamed}')
        _, error = stale.communicate(f'create table {renamed}.sample (id integer);\nrollback;\n', timeout=20)
        assert stale.returncode and '40001:' in error, error
    assert sql(f"select to_regclass('{renamed}.sample') is null").stdout.strip() == 't'


def check_drop_cleanup(schema, isolation):
    protected = schema + '_private'
    sql(f'create schema {protected}; create table {schema}.sample (id integer)')
    oid = int(sql(f"select '{schema}.sample'::regclass::oid").stdout.strip())
    registered = f'select exists(select from migration_guard_private.protected_relations where relation_id={oid})'
    with session(prefix + '_first') as stale:
        hold(stale, f'begin isolation level {isolation}')
        # An approved round trip keeps the physical truncate guard and its registration.
        sql(f"""begin; alter table {schema}.sample set schema {protected};
            select migration_guard_private.authorize_change('leave scope',array['{protected}','sample'],'Return local CI fixture');
            alter table {protected}.sample set schema {schema}; commit""")
        assert sql(registered).stdout.strip() == 't'
        _, error = stale.communicate(f'drop table {schema}.sample;\nrollback;\n', timeout=20)
        assert stale.returncode and '40001:' in error, error
    assert sql(f"select to_regclass('{schema}.sample')::oid={oid}").stdout.strip() == 't'
    sql(f'begin isolation level {isolation}; drop table {schema}.sample; commit')
    assert sql(registered).stdout.strip() == 'f', 'Dropping the table must remove its exact registry entry'


def check_foreign_maintenance(schema, isolation):
    protected = schema + '_private'
    table = protected + '.foreign_sample'
    # The wrapper has no handler, connection, or remote data.
    sql(f'create schema {protected}; create foreign data wrapper {schema}; create server {schema} foreign data wrapper {schema}')
    rename_column = f'alter foreign table {table} rename column id to entry_id'
    try:
        with session(prefix + '_first') as stale:
            hold(stale, f'begin isolation level {isolation}')
            sql(f'create foreign table {table} (id integer) server {schema}')
            _, error = stale.communicate(rename_column + ';\nrollback;\n', timeout=20)
            assert stale.returncode and '40001:' in error, error
        sql(f'begin isolation level {isolation}; {rename_column}; commit')
        assert sql(f"""select exists(select from migration_guard_private.protected_relations
            where relation_id='{table}'::regclass and object_names=array['{protected}','foreign_sample']
              and not truncate_guard_attached)""").stdout.strip() == 't'
        assert sql(f"""select exists(select from pg_attribute
            where attrelid='{table}'::regclass and attname='entry_id' and not attisdropped)""").stdout.strip() == 't'
    finally:
        if sql(f"select to_regclass('{table}') is not null").stdout.strip() == 't':
            sql(f"""begin; select migration_guard_private.authorize_change('drop table',array['{protected}','foreign_sample'],
                'Remove local CI fixture'); drop foreign table {table}; commit""")
        sql(f'drop server {schema}; drop foreign data wrapper {schema}')


def cleanup(schema):
    for name in (schema, schema + '_private'):
        if sql(f"select to_regnamespace('{name}') is null").stdout.strip() == 't':
            continue
        statements = []
        if sql(f"select to_regclass('{name}.sample') is not null").stdout.strip() == 't':
            statements += [f"select migration_guard_private.authorize_change('drop table',array['{name}','sample'],'Remove local CI fixture')",
                           f'drop table {name}.sample']
        if schema.endswith('_cascade_first_private'):
            statements.append(f'drop type if exists {name}.record_shape')
        statements += [f"select migration_guard_private.authorize_change('drop schema',array['{name}'],'Remove local CI fixture')",
                       f'drop schema {name}']
        sql('begin; ' + '; '.join(statements) + '; commit')


for case in ('create_first', 'rename_first', 'repeatable_read', 'serializable', 'drop_repeatable_read', 'drop_serializable',
             'drop_first_private', 'cascade_first_private', 'foreign_repeatable_read', 'foreign_serializable'):
    fixture = prefix + '_' + case
    sql(f'create schema {fixture}')
    try:
        if case in ('create_first', 'rename_first'):
            check_read_committed(fixture, case == 'rename_first')
        elif case in ('drop_first_private', 'cascade_first_private'):
            check_drop_then_rename(fixture, case == 'cascade_first_private')
        elif case.startswith('drop_'):
            check_drop_cleanup(fixture, case[5:].replace('_', ' '))
        elif case.startswith('foreign_'):
            check_foreign_maintenance(fixture, case[8:].replace('_', ' '))
        else:
            check_fixed_snapshot(fixture, case.replace('_', ' '))
        print('PASS schema DDL ordering: ' + case, flush=True)
    finally:
        cleanup(fixture)
