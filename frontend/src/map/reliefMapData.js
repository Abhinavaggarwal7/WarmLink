import { categories } from '../services/api.js';
import { LOCALITY_CENTERS, MAP_LOCALITIES } from './localityCoordinates.js';

export const DEFAULT_MAP_FILTERS = Object.freeze({
  category: 'All',
  locality: 'All',
  urgency: 'All',
  includeDonations: true,
  includeRequests: true,
  includeDeliveries: true,
  includeMatches: true,
});

const amount = (value) => Math.max(0, Number.isFinite(Number(value)) ? Number(value) : 0);
const isKnownLocality = (locality) => Object.hasOwn(LOCALITY_CENTERS, locality);

export function getMatchAllocations(match) {
  if (Array.isArray(match?.allocations)) {
    return match.allocations.map((allocation) => ({
      ...allocation,
      donation: allocation.donation ?? {},
      donationId: allocation.donationId ?? allocation.donation?.id,
      allocatedQuantity: amount(allocation.allocatedQuantity),
    }));
  }
  if (match?.donation) {
    return [{
      donation: match.donation,
      donationId: match.donation.id,
      allocatedQuantity: amount(match.allocatedQuantity),
    }];
  }
  return [];
}

export function getMatchCoverage(match) {
  if (Number.isFinite(Number(match?.fulfillmentPercentage))) {
    return Math.min(100, Math.max(0, Number(match.fulfillmentPercentage)));
  }
  const request = match?.request ?? {};
  const requested = amount(request.requestedQuantity);
  if (!requested) return 0;
  const planned = getMatchAllocations(match).reduce((sum, allocation) => sum + allocation.allocatedQuantity, 0);
  return Math.min(100, Math.round((amount(request.fulfilledQuantity) + amount(request.reservedQuantity) + planned) * 100 / requested));
}

function recordMatches(record, filters) {
  const categoryMatches = filters.category === 'All' || record.category === filters.category;
  const localityMatches = filters.locality === 'All' || record.locality === filters.locality;
  return categoryMatches && localityMatches;
}

export function filterReliefData({ donations = [], requests = [], deliveries = [], matches = [] }, filters = DEFAULT_MAP_FILTERS) {
  const options = { ...DEFAULT_MAP_FILTERS, ...filters };
  const visibleDonations = options.includeDonations
    ? donations.filter((donation) => recordMatches(donation, options)
      && (amount(donation.availableQuantity) + amount(donation.reservedQuantity) + amount(donation.deliveredQuantity) > 0))
    : [];
  const visibleRequests = options.includeRequests
    ? requests.filter((request) => recordMatches(request, options)
      && (options.urgency === 'All' || request.urgency === options.urgency)
      && (amount(request.remainingQuantity) + amount(request.reservedQuantity) + amount(request.fulfilledQuantity) > 0))
    : [];
  const visibleDeliveries = options.includeDeliveries
    ? deliveries.filter((delivery) => delivery.status === 'RESERVED'
      && amount(delivery.remainingDeliveryQuantity) > 0
      && (options.category === 'All' || delivery.category === options.category)
      && (options.locality === 'All' || delivery.pickupLocality === options.locality || delivery.destinationLocality === options.locality))
    : [];
  const visibleMatches = options.includeMatches
    ? matches.filter((match) => {
      const request = match.request ?? {};
      const allocations = getMatchAllocations(match);
      const localities = [request.locality, ...allocations.map(({ donation }) => donation.locality)];
      return (options.category === 'All' || request.category === options.category)
        && (options.urgency === 'All' || request.urgency === options.urgency)
        && (options.locality === 'All' || localities.includes(options.locality));
    })
    : [];

  return { donations: visibleDonations, requests: visibleRequests, deliveries: visibleDeliveries, matches: visibleMatches };
}

function emptyLocality(locality) {
  return {
    locality,
    availableUnits: 0,
    outstandingUnits: 0,
    reservedUnits: 0,
    deliveredUnits: 0,
    activeDeliveries: [],
    openRequests: [],
    highPriorityRequirements: [],
    relevantMatches: [],
    categoryBreakdown: Object.fromEntries(categories.map((category) => [category, {
      availableUnits: 0,
      outstandingUnits: 0,
      reservedUnits: 0,
      deliveredUnits: 0,
    }])),
  };
}

function addBreakdown(locality, category, field, value) {
  if (!locality.categoryBreakdown[category]) {
    locality.categoryBreakdown[category] = { availableUnits: 0, outstandingUnits: 0, reservedUnits: 0, deliveredUnits: 0 };
  }
  locality.categoryBreakdown[category][field] += amount(value);
}

export function aggregateReliefData(data, filters = DEFAULT_MAP_FILTERS) {
  const options = { ...DEFAULT_MAP_FILTERS, ...filters };
  // Layer toggles affect map rendering only. Keep balances and the detail panel
  // based on the same category, locality and urgency filters with every layer on.
  const records = filterReliefData(data, {
    ...options,
    includeDonations: true,
    includeRequests: true,
    includeDeliveries: true,
    includeMatches: true,
  });
  const visualization = filterReliefData(data, options);
  const localities = MAP_LOCALITIES
    .filter((locality) => options.locality === 'All' || options.locality === locality)
    .map(emptyLocality);
  const byLocality = new Map(localities.map((locality) => [locality.locality, locality]));
  const unknownIds = new Set();
  const unknownIdsByLayer = { donations: new Set(), requests: new Set(), deliveries: new Set() };
  const unknown = {
    availableUnits: 0,
    outstandingUnits: 0,
    reservedUnits: 0,
    deliveredUnits: 0,
    recordCount: 0,
    categoryBreakdown: Object.fromEntries(categories.map((category) => [category, {
      availableUnits: 0,
      outstandingUnits: 0,
      reservedUnits: 0,
      deliveredUnits: 0,
    }])),
  };
  const unknownFor = (layer, id) => {
    if (id !== undefined && id !== null) {
      unknownIds.add(String(id));
      unknownIdsByLayer[layer].add(String(id));
    }
  };

  for (const donation of records.donations) {
    const locality = byLocality.get(donation.locality);
    if (!locality) {
      if (options.locality === 'All' && !isKnownLocality(donation.locality)) {
        const available = amount(donation.availableQuantity);
        unknown.availableUnits += available;
        unknown.categoryBreakdown[donation.category] ??= { availableUnits: 0, outstandingUnits: 0, reservedUnits: 0, deliveredUnits: 0 };
        unknown.categoryBreakdown[donation.category].availableUnits += available;
        unknownFor('donations', donation.id);
      }
      continue;
    }
    const available = amount(donation.availableQuantity);
    locality.availableUnits += available;
    addBreakdown(locality, donation.category, 'availableUnits', available);
  }

  for (const request of records.requests) {
    const locality = byLocality.get(request.locality);
    if (!locality) {
      if (options.locality === 'All' && !isKnownLocality(request.locality)) {
        const outstanding = amount(request.remainingQuantity);
        const reserved = amount(request.reservedQuantity);
        const delivered = amount(request.fulfilledQuantity);
        unknown.outstandingUnits += outstanding;
        unknown.reservedUnits += reserved;
        unknown.deliveredUnits += delivered;
        unknown.categoryBreakdown[request.category] ??= { availableUnits: 0, outstandingUnits: 0, reservedUnits: 0, deliveredUnits: 0 };
        unknown.categoryBreakdown[request.category].outstandingUnits += outstanding;
        unknown.categoryBreakdown[request.category].reservedUnits += reserved;
        unknown.categoryBreakdown[request.category].deliveredUnits += delivered;
        unknownFor('requests', request.id);
      }
      continue;
    }
    const outstanding = amount(request.remainingQuantity);
    const reserved = amount(request.reservedQuantity);
    const delivered = amount(request.fulfilledQuantity);
    locality.outstandingUnits += outstanding;
    locality.reservedUnits += reserved;
    locality.deliveredUnits += delivered;
    addBreakdown(locality, request.category, 'outstandingUnits', outstanding);
    addBreakdown(locality, request.category, 'reservedUnits', reserved);
    addBreakdown(locality, request.category, 'deliveredUnits', delivered);
    if (outstanding > 0) {
      locality.openRequests.push(request);
      if (request.urgency === 'HIGH') locality.highPriorityRequirements.push(request);
    }
  }

  for (const delivery of records.deliveries) {
    const involved = new Set([delivery.pickupLocality, delivery.destinationLocality]);
    for (const localityName of involved) {
      const locality = byLocality.get(localityName);
      if (locality) locality.activeDeliveries.push(delivery);
    }
    if (options.locality === 'All' && [...involved].some((localityName) => !isKnownLocality(localityName))) unknownFor('deliveries', delivery.id);
  }

  for (const match of records.matches) {
    const requestLocality = match.request?.locality;
    const allocationLocalities = getMatchAllocations(match).map(({ donation }) => donation.locality);
    const relevantLocalities = new Set([requestLocality, ...allocationLocalities]);
    for (const localityName of relevantLocalities) {
      const locality = byLocality.get(localityName);
      if (locality) locality.relevantMatches.push(match);
    }
  }

  unknown.recordCount = unknownIds.size;
  const visibleUnknownIds = new Set([
    ...(options.includeDonations ? unknownIdsByLayer.donations : []),
    ...(options.includeRequests ? unknownIdsByLayer.requests : []),
    ...(options.includeDeliveries ? unknownIdsByLayer.deliveries : []),
  ]);
  const total = (field) => localities.reduce((sum, locality) => sum + locality[field], 0) + unknown[field];
  return {
    localities,
    unknown,
    visible: records,
    stats: {
      availableUnits: total('availableUnits'),
      outstandingUnits: total('outstandingUnits'),
      reservedUnits: total('reservedUnits'),
      deliveredUnits: total('deliveredUnits'),
      activeDeliveries: records.deliveries.length,
      recommendations: records.matches.length,
    },
    visualization: { ...visualization, unknownRecordCount: visibleUnknownIds.size },
  };
}
