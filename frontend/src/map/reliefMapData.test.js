import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateReliefData, DEFAULT_MAP_FILTERS, filterReliefData, getMatchAllocations, getMatchCoverage } from './reliefMapData.js';
import { getLocalityCoordinates, MAP_LOCALITIES } from './localityCoordinates.js';

const donations = [
  { id: 'd1', locality: 'Gomti Nagar', category: 'Blankets', availableQuantity: 3, reservedQuantity: 2, deliveredQuantity: 1 },
  { id: 'd2', locality: 'Gomti Nagar', category: 'Jackets', availableQuantity: 4, reservedQuantity: 0, deliveredQuantity: 0 },
  { id: 'd3', locality: 'Aliganj', category: 'Blankets', availableQuantity: 5, reservedQuantity: 0, deliveredQuantity: 0 },
];

const requests = [
  { id: 'r1', locality: 'Aliganj', category: 'Blankets', urgency: 'HIGH', requestedQuantity: 20, remainingQuantity: 10, reservedQuantity: 5, fulfilledQuantity: 5 },
  { id: 'r2', locality: 'Gomti Nagar', category: 'Jackets', urgency: 'LOW', requestedQuantity: 2, remainingQuantity: 2, reservedQuantity: 0, fulfilledQuantity: 0 },
];

const deliveries = [
  { id: 'x1', pickupLocality: 'Gomti Nagar', destinationLocality: 'Aliganj', category: 'Blankets', status: 'RESERVED', remainingDeliveryQuantity: 5 },
  { id: 'x2', pickupLocality: 'Gomti Nagar', destinationLocality: 'Aliganj', category: 'Blankets', status: 'DELIVERED', remainingDeliveryQuantity: 0 },
];

const matches = [{
  request: requests[0],
  allocations: [
    { donationId: 'd1', donation: donations[0], allocatedQuantity: 3 },
    { donationId: 'd3', donation: donations[2], allocatedQuantity: 4 },
  ],
  totalAllocatedQuantity: 7,
  remainingRequirement: 3,
  fulfillmentPercentage: 85,
  status: 'PARTIAL_MATCH',
}];

const data = { donations, requests, deliveries, matches };

test('aggregates locality balances without counting delivery rows as extra inventory', () => {
  const result = aggregateReliefData(data);
  const gomti = result.localities.find(({ locality }) => locality === 'Gomti Nagar');
  const aliganj = result.localities.find(({ locality }) => locality === 'Aliganj');

  assert.equal(gomti.availableUnits, 7);
  assert.equal(gomti.outstandingUnits, 2);
  assert.equal(gomti.reservedUnits, 0);
  assert.equal(gomti.activeDeliveries.length, 1);
  assert.equal(aliganj.outstandingUnits, 10);
  assert.equal(aliganj.reservedUnits, 5);
  assert.equal(aliganj.deliveredUnits, 5);
  assert.equal(aliganj.categoryBreakdown.Blankets.reservedUnits, 5);
  assert.equal(aliganj.openRequests.length, 1);
  assert.equal(aliganj.highPriorityRequirements[0].id, 'r1');
  assert.equal(result.stats.reservedUnits, 5);
  assert.equal(result.stats.deliveredUnits, 5);
});

test('applies category, locality, urgency and layer filters to the same snapshot', () => {
  const filters = {
    category: 'Blankets', locality: 'Gomti Nagar', urgency: 'HIGH',
    includeDonations: true, includeRequests: true, includeDeliveries: false, includeMatches: true,
  };
  const visible = filterReliefData(data, filters);
  const result = aggregateReliefData(data, filters);

  assert.deepEqual(visible.donations.map(({ id }) => id), ['d1']);
  assert.deepEqual(visible.requests, []);
  assert.deepEqual(visible.deliveries, []);
  assert.deepEqual(visible.matches.map(({ request }) => request.id), ['r1']);
  assert.equal(result.localities.length, 1);
  assert.equal(result.localities[0].availableUnits, 3);
  assert.equal(result.localities[0].relevantMatches.length, 1);
  assert.equal(result.stats.outstandingUnits, 0);
  assert.equal(aggregateReliefData(data, { category: 'Blankets' }).stats.availableUnits, 8);
  assert.equal(aggregateReliefData(data, { category: 'Blankets' }).stats.outstandingUnits, 10);
  assert.equal(aggregateReliefData(data, { urgency: 'LOW' }).stats.outstandingUnits, 2);

  assert.equal(filterReliefData(data, { ...filters, urgency: 'LOW' }).matches.length, 0);
  assert.equal(filterReliefData(data, { ...filters, includeMatches: false }).matches.length, 0);

  const allLayersHidden = aggregateReliefData(data, {
    ...filters,
    includeDonations: false,
    includeRequests: false,
    includeDeliveries: false,
    includeMatches: false,
  });
  assert.deepEqual(allLayersHidden.stats, result.stats);
  assert.equal(allLayersHidden.localities[0].availableUnits, 3);
  assert.deepEqual(allLayersHidden.visualization.donations, []);
  assert.deepEqual(allLayersHidden.visualization.requests, []);
  assert.deepEqual(allLayersHidden.visualization.deliveries, []);
  assert.deepEqual(allLayersHidden.visualization.matches, []);
});

test('enables every map layer by default', () => {
  assert.equal(DEFAULT_MAP_FILTERS.includeDonations, true);
  assert.equal(DEFAULT_MAP_FILTERS.includeRequests, true);
  assert.equal(DEFAULT_MAP_FILTERS.includeDeliveries, true);
  assert.equal(DEFAULT_MAP_FILTERS.includeMatches, true);
});

test('retains partial multi-donor allocations and their total projected coverage', () => {
  const allocationList = getMatchAllocations(matches[0]);
  assert.equal(allocationList.length, 2);
  assert.deepEqual(allocationList.map(({ allocatedQuantity }) => allocatedQuantity), [3, 4]);
  assert.equal(allocationList.reduce((sum, allocation) => sum + allocation.allocatedQuantity, 0), 7);
  assert.equal(matches[0].remainingRequirement, 3);
  assert.equal(getMatchCoverage(matches[0]), 85);
});

test('uses no coordinates for unknown locality names and keeps them in an aggregate fallback', () => {
  const privateLikeLocality = '123 Example Road';
  const result = aggregateReliefData({
    donations: [{ id: 'unknown-d', locality: privateLikeLocality, category: 'Socks', availableQuantity: 6, reservedQuantity: 0, deliveredQuantity: 0 }],
    requests: [], deliveries: [], matches: [],
  });

  assert.equal(getLocalityCoordinates(privateLikeLocality), null);
  assert.equal(MAP_LOCALITIES.includes(privateLikeLocality), false);
  assert.equal(result.localities.some(({ locality }) => locality === privateLikeLocality), false);
  assert.equal(result.unknown.availableUnits, 6);
  assert.equal(result.unknown.recordCount, 1);
  assert.equal(Object.hasOwn(result.unknown, 'locality'), false);
});

test('exposes only the six configured approximate locality centers', () => {
  assert.deepEqual([...MAP_LOCALITIES].sort(), ['Alambagh', 'Aliganj', 'Chowk', 'Gomti Nagar', 'Hazratganj', 'Indira Nagar'].sort());
  for (const locality of MAP_LOCALITIES) {
    const point = getLocalityCoordinates(locality);
    assert.ok(point.latitude >= 26.7 && point.latitude <= 27);
    assert.ok(point.longitude >= 80.8 && point.longitude <= 81.1);
  }
});
