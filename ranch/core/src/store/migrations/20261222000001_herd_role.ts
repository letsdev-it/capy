import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  const herds = await knex('fleet_herds').select('name', 'roles');
  for (const herd of herds) {
    const roles = JSON.parse(herd.roles);
    if (
      !Array.isArray(roles) ||
      roles.length !== 1 ||
      typeof roles[0] !== 'string' ||
      !roles[0].trim()
    ) {
      throw new Error(
        `Configure one role for herd ${herd.name} before upgrading`,
      );
    }
    await knex('fleet_herds')
      .where({ name: herd.name })
      .update({ roles: roles[0] });
  }
  await knex.schema.alterTable('fleet_herds', table =>
    table.renameColumn('roles', 'role'),
  );
  await updateRegistrations(knex, true);
}

export async function down(knex: Knex): Promise<void> {
  await updateRegistrations(knex, false);
  for (const herd of await knex('fleet_herds').select('name', 'role')) {
    await knex('fleet_herds')
      .where({ name: herd.name })
      .update({ role: JSON.stringify([herd.role]) });
  }
  await knex.schema.alterTable('fleet_herds', table =>
    table.renameColumn('role', 'roles'),
  );
}

async function updateRegistrations(knex: Knex, upgrading: boolean) {
  for (const host of await knex('fleet_hosts').select('name', 'registration')) {
    const registration = JSON.parse(host.registration);
    for (const herd of registration.herds) {
      if (upgrading) {
        herd.role = herd.roles[0];
        delete herd.roles;
      } else {
        herd.roles = [herd.role];
        delete herd.role;
      }
    }
    await knex('fleet_hosts')
      .where({ name: host.name })
      .update({ registration: JSON.stringify(registration) });
  }
}
