import assert from 'node:assert/strict';
import test from 'node:test';
import { canManageUsers, canSendMessage, canViewConversation } from '../src/server/access.js';
import type { AuthUser } from '../src/server/types.js';

const employee: AuthUser = {
  id: '4c60f206-2e35-4f4a-b0db-c8c7402f0c6f',
  login: 'employee',
  displayName: 'Сотрудник',
  role: 'employee',
  isActive: true,
};

const admin: AuthUser = { ...employee, role: 'admin' };

test('только активный администратор управляет пользователями', () => {
  assert.equal(canManageUsers(admin), true);
  assert.equal(canManageUsers(employee), false);
  assert.equal(canManageUsers({ ...admin, isActive: false }), false);
  assert.equal(canManageUsers(), false);
});

test('все активные сотрудники видят общие чаты и чаты договоров MVP', () => {
  assert.equal(canViewConversation(employee, { accessType: 'all_employees' }), true);
  assert.equal(canViewConversation({ ...employee, isActive: false }, { accessType: 'all_employees' }), false);
});

test('чат участников доступен участнику и администратору', () => {
  assert.equal(canViewConversation(employee, { accessType: 'participants' }), false);
  assert.equal(canViewConversation(employee, { accessType: 'participants' }, true), true);
  assert.equal(canViewConversation(admin, { accessType: 'participants' }), true);
});

test('неприглашённый администратор видит закрытый чат, но не может писать', () => {
  assert.equal(canViewConversation({ ...admin, isActive: false }, { accessType: 'participants' }), false);
  assert.equal(canSendMessage(admin, { accessType: 'participants', archivedAt: null }), false);
  assert.equal(canSendMessage(admin, { accessType: 'participants', archivedAt: null }, true), true);
  assert.equal(canSendMessage(employee, { accessType: 'participants', archivedAt: null }, true), true);
  assert.equal(canSendMessage(employee, { accessType: 'participants', archivedAt: null }), false);
  assert.equal(canSendMessage(admin, { accessType: 'all_employees', archivedAt: null }), true);
});

test('архивный чат остаётся доступен для чтения, но не для отправки', () => {
  const archived = { accessType: 'all_employees' as const, archivedAt: new Date().toISOString() };
  assert.equal(canViewConversation(employee, archived), true);
  assert.equal(canSendMessage(employee, archived), false);
  assert.equal(canSendMessage(employee, { ...archived, archivedAt: null }), true);
});
