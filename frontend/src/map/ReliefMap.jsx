import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronDown,
  CircleHelp,
  Crosshair,
  FilterX,
  GitCompareArrows,
  Layers3,
  List,
  MapPin,
  PackageCheck,
  Truck,
} from 'lucide-react';
import { categories } from '../services/api.js';
import { LUCKNOW_CENTER, LOCALITY_CENTERS, MAP_LOCALITIES } from './localityCoordinates.js';
import { OPENSTREETMAP_TILE_OPTIONS, OPENSTREETMAP_TILE_URL } from './tileConfig.js';
import {
  aggregateReliefData,
  DEFAULT_MAP_FILTERS,
  getMatchAllocations,
  getMatchCoverage,
} from './reliefMapData.js';

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

function quantity(value) {
  return Number(value || 0).toLocaleString('en-IN');
}

function displayLocality(locality) {
  return LOCALITY_CENTERS[locality] ? locality : 'Unmapped locality';
}

function hasMapActivity(locality) {
  return locality.availableUnits > 0
    || locality.outstandingUnits > 0
    || locality.reservedUnits > 0
    || locality.deliveredUnits > 0
    || locality.activeDeliveries.length > 0
    || locality.relevantMatches.length > 0;
}

function markerHtml(locality, selected) {
  const available = locality.availableUnits;
  const needed = locality.outstandingUnits;
  const activeDeliveries = locality.activeDeliveries.length;
  const reserved = locality.reservedUnits;
  const delivered = locality.deliveredUnits;
  const recommendations = locality.relevantMatches.length;
  const primaryValue = available || needed || activeDeliveries || reserved || delivered || recommendations;
  const tone = available ? 'supply' : needed ? 'need' : activeDeliveries || reserved ? 'transit' : delivered ? 'delivered' : 'match';
  const badges = [
    available > 0 && needed > 0 ? `<span class="relief-marker-badge need" aria-hidden="true">${quantity(needed)}</span>` : '',
    activeDeliveries > 0 && (available > 0 || needed > 0 || reserved > 0 || delivered > 0) ? `<span class="relief-marker-badge transit" aria-hidden="true">D${quantity(activeDeliveries)}</span>` : '',
    locality.highPriorityRequirements.length > 0 ? '<span class="relief-marker-urgent" aria-hidden="true">!</span>' : '',
  ].filter(Boolean).join('');
  return `<div class="relief-pin ${tone} ${selected ? 'is-selected' : ''}" aria-hidden="true"><span class="relief-pin-count">${quantity(primaryValue)}</span>${badges}</div>`;
}

function localityTooltip(locality) {
  const categoriesInView = Object.entries(locality.categoryBreakdown)
    .filter(([, values]) => values.availableUnits + values.outstandingUnits + values.reservedUnits + values.deliveredUnits > 0)
    .map(([category, values]) => `<li><b>${escapeHtml(category)}</b><span>${quantity(values.availableUnits)} available · ${quantity(values.outstandingUnits)} needed · ${quantity(values.reservedUnits)} reserved · ${quantity(values.deliveredUnits)} delivered</span></li>`)
    .join('');
  return `<div class="relief-hover-card"><b>${escapeHtml(locality.locality)}</b><span>${quantity(locality.availableUnits)} available · ${quantity(locality.outstandingUnits)} outstanding</span><span>${quantity(locality.reservedUnits)} reserved · ${quantity(locality.deliveredUnits)} delivered</span>${locality.highPriorityRequirements.length ? `<span class="priority">${locality.highPriorityRequirements.length} high-priority ${locality.highPriorityRequirements.length === 1 ? 'need' : 'needs'}</span>` : ''}${locality.activeDeliveries.length ? `<span>${locality.activeDeliveries.length} active ${locality.activeDeliveries.length === 1 ? 'delivery' : 'deliveries'}</span>` : ''}${categoriesInView ? `<ul>${categoriesInView}</ul>` : ''}</div>`;
}

function arrowLocation(origin, destination) {
  const progress = 0.68;
  const meanLatitude = (origin.latitude + destination.latitude) / 2 * Math.PI / 180;
  const dx = destination.longitude - origin.longitude;
  const dy = -(destination.latitude - origin.latitude) / Math.cos(meanLatitude);
  const angle = Math.atan2(dy, dx) * 180 / Math.PI;
  return {
    latitude: origin.latitude + (destination.latitude - origin.latitude) * progress,
    longitude: origin.longitude + (destination.longitude - origin.longitude) * progress,
    angle,
  };
}

function allocationGroups(match) {
  const groups = new Map();
  for (const allocation of getMatchAllocations(match)) {
    const locality = allocation.donation.locality;
    if (!LOCALITY_CENTERS[locality]) continue;
    const current = groups.get(locality) ?? { locality, quantity: 0, donors: 0, allocations: [] };
    current.quantity += allocation.allocatedQuantity;
    current.donors += 1;
    current.allocations.push(allocation);
    groups.set(locality, current);
  }
  return [...groups.values()];
}

export default function ReliefMap({ donations, requests, matches, deliveries }) {
  const navigate = useNavigate();
  const mapHost = useRef(null);
  const mapRef = useRef(null);
  const overlayRef = useRef(null);
  const leafletRef = useRef(null);
  const [map, setMap] = useState(null);
  const [mapError, setMapError] = useState('');
  const [tileFailure, setTileFailure] = useState(false);
  const [tilesLoaded, setTilesLoaded] = useState(false);
  const [manualListFallback, setManualListFallback] = useState(false);
  const [filters, setFilters] = useState({ ...DEFAULT_MAP_FILTERS });
  const [selectedLocality, setSelectedLocality] = useState('');
  const [selectedMatchId, setSelectedMatchId] = useState('');

  const aggregated = useMemo(() => aggregateReliefData({ donations, requests, matches, deliveries }, filters), [
    donations, requests, matches, deliveries, filters,
  ]);
  const mapLocalities = useMemo(() => aggregated.localities.map((locality) => ({
    ...locality,
    availableUnits: filters.includeDonations ? locality.availableUnits : 0,
    outstandingUnits: filters.includeRequests ? locality.outstandingUnits : 0,
    reservedUnits: filters.includeRequests ? locality.reservedUnits : 0,
    deliveredUnits: filters.includeRequests ? locality.deliveredUnits : 0,
    activeDeliveries: filters.includeDeliveries ? locality.activeDeliveries : [],
    openRequests: filters.includeRequests ? locality.openRequests : [],
    highPriorityRequirements: filters.includeRequests ? locality.highPriorityRequirements : [],
    relevantMatches: filters.includeMatches ? locality.relevantMatches : [],
  })), [aggregated.localities, filters]);
  const activeLocality = aggregated.localities.find(({ locality }) => locality === selectedLocality)
    ?? aggregated.localities.find(hasMapActivity)
    ?? (filters.locality !== 'All' ? aggregated.localities[0] : null)
    ?? null;
  const markerLocalities = useMemo(() => mapLocalities.filter(hasMapActivity), [mapLocalities]);
  const selectedMatch = aggregated.visible.matches.find(({ request }) => request.id === selectedMatchId) ?? null;
  const mapUnavailable = Boolean(mapError || tileFailure);
  const showLocalityList = mapUnavailable || manualListFallback;

  useEffect(() => {
    if (activeLocality && selectedLocality !== activeLocality.locality) setSelectedLocality(activeLocality.locality);
  }, [activeLocality, selectedLocality]);

  useEffect(() => {
    if (!mapHost.current) return undefined;
    let instance;
    let tileLayer;
    let resizeFrame;
    let cancelled = false;
    try {
      // Leaflet and its CSS are loaded only when this route is opened.
      Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')]).then(([{ default: L }]) => {
        if (cancelled || !mapHost.current) return;
        leafletRef.current = L;
        instance = L.map(mapHost.current, {
          center: LUCKNOW_CENTER,
          zoom: 12,
          zoomSnap: 0.25,
          zoomDelta: 0.5,
          minZoom: 9,
          maxZoom: 18,
          scrollWheelZoom: false,
          zoomControl: false,
          preferCanvas: true,
        });
        const cityPoints = MAP_LOCALITIES.map((locality) => {
          const point = LOCALITY_CENTERS[locality];
          return [point.latitude, point.longitude];
        });
        instance.fitBounds(L.latLngBounds(cityPoints), { padding: [54, 54], maxZoom: 12.5, animate: false });
        L.control.zoom({ position: 'topright' }).addTo(instance);
        tileLayer = L.tileLayer(OPENSTREETMAP_TILE_URL, OPENSTREETMAP_TILE_OPTIONS);
        tileLayer.on('tileerror', () => {
          setTileFailure(true);
          tileLayer.remove();
        });
        tileLayer.once('load', () => setTilesLoaded(true));
        tileLayer.addTo(instance);
        overlayRef.current = L.layerGroup().addTo(instance);
        mapRef.current = instance;
        setMap(instance);
        resizeFrame = window.requestAnimationFrame(() => instance?.invalidateSize());
      }).catch(() => {
        if (!cancelled) setMapError('The interactive map could not be initialized. Use the locality list below to explore the current snapshot.');
      });
    } catch {
      setMapError('The interactive map could not be initialized. Use the locality list below to explore the current snapshot.');
    }

    return () => {
      cancelled = true;
      if (resizeFrame) window.cancelAnimationFrame(resizeFrame);
      if (tileLayer) tileLayer.off();
      if (instance) {
        instance.off();
        instance.remove();
      }
      mapRef.current = null;
      overlayRef.current = null;
      leafletRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!map || !overlayRef.current) return undefined;
    const L = leafletRef.current;
    if (!L) return undefined;
    const overlays = overlayRef.current;
    overlays.clearLayers();
    if (tileFailure || mapError) return undefined;

    for (const locality of markerLocalities) {
      const point = LOCALITY_CENTERS[locality.locality];
      const fullLocality = aggregated.localities.find(({ locality: name }) => name === locality.locality) ?? locality;
      const label = `${locality.locality}: ${quantity(fullLocality.availableUnits)} available units, ${quantity(fullLocality.outstandingUnits)} outstanding units, ${quantity(fullLocality.reservedUnits)} reserved units, ${quantity(fullLocality.deliveredUnits)} delivered units${fullLocality.highPriorityRequirements.length ? ', high-priority requirements' : ''}`;
      const icon = L.divIcon({
        className: 'relief-marker-icon',
        html: markerHtml(locality, locality.locality === activeLocality?.locality),
        iconSize: [38, 38],
        iconAnchor: [19, 19],
      });
      const marker = L.marker([point.latitude, point.longitude], { icon, title: label, alt: label, keyboard: true, riseOnHover: true });
      marker.addTo(overlays);
      marker.bindTooltip(localityTooltip(fullLocality), {
        direction: 'top', offset: [0, -19], className: 'relief-locality-tooltip', opacity: 0.98, sticky: true,
      });
      marker.on('click', () => setSelectedLocality(locality.locality));
      marker.on('focus', () => marker.openTooltip());
      marker.on('blur', () => marker.closeTooltip());
      const element = marker.getElement();
      if (element) {
        element.setAttribute('role', 'button');
        element.setAttribute('aria-label', label);
        element.setAttribute('aria-pressed', String(locality.locality === activeLocality?.locality));
      }
    }

    if (selectedMatch && filters.includeMatches) {
      const destinationName = selectedMatch.request?.locality;
      const destination = LOCALITY_CENTERS[destinationName];
      if (destination) {
        const grouped = allocationGroups(selectedMatch);
        const sameLocality = [];
        for (const origin of grouped) {
          if (origin.locality === destinationName) {
            sameLocality.push(origin);
            continue;
          }
          const source = LOCALITY_CENTERS[origin.locality];
          const line = L.polyline([
            [source.latitude, source.longitude],
            [destination.latitude, destination.longitude],
          ], { color: '#bd7048', weight: 3.5, opacity: 0.96, dashArray: '7 8', lineCap: 'round' });
          line.bindTooltip(`${quantity(origin.quantity)} ${selectedMatch.request.category.toLowerCase()} · ${origin.donors} ${origin.donors === 1 ? 'donor' : 'donors'}`, {
            permanent: true, direction: 'center', className: 'relief-allocation-label', opacity: 0.96,
          });
          line.addTo(overlays);
          const arrow = arrowLocation(source, destination);
          const arrowIcon = L.divIcon({
            className: 'relief-direction-icon',
            html: `<span class="relief-direction-arrow" style="transform:rotate(${arrow.angle.toFixed(1)}deg)" aria-hidden="true">➤</span>`,
            iconSize: [20, 20],
            iconAnchor: [10, 10],
          });
          L.marker([arrow.latitude, arrow.longitude], { icon: arrowIcon, interactive: false, keyboard: false, zIndexOffset: 1000 }).addTo(overlays);
        }
        sameLocality.forEach((origin) => {
          L.circleMarker([destination.latitude, destination.longitude], {
            radius: 8, color: '#bd7048', weight: 2, fillColor: '#fff8f2', fillOpacity: 0.9,
          }).bindTooltip(`${quantity(origin.quantity)} ${selectedMatch.request.category.toLowerCase()} · same locality`, {
            permanent: true, direction: 'bottom', className: 'relief-allocation-label', opacity: 0.96,
          }).addTo(overlays);
        });
      }
    }
    return () => overlays.clearLayers();
  }, [map, markerLocalities, aggregated.localities, activeLocality, selectedMatch, filters.includeMatches, tileFailure, mapError]);

  useEffect(() => {
    if (!map || showLocalityList) return undefined;
    const frame = window.requestAnimationFrame(() => map.invalidateSize({ pan: false }));
    return () => window.cancelAnimationFrame(frame);
  }, [map, showLocalityList]);

  const fitResults = useCallback(() => {
    const currentMap = mapRef.current;
    if (!currentMap) return;
    const L = leafletRef.current;
    if (!L) return;
    const points = markerLocalities.map(({ locality }) => LOCALITY_CENTERS[locality]).filter(Boolean);
    if (filters.includeMatches && selectedMatch?.request?.locality && LOCALITY_CENTERS[selectedMatch.request.locality]) {
      points.push(LOCALITY_CENTERS[selectedMatch.request.locality]);
      allocationGroups(selectedMatch).forEach(({ locality }) => points.push(LOCALITY_CENTERS[locality]));
    }
    if (!points.length) {
      const localityBounds = L.latLngBounds(MAP_LOCALITIES.map((locality) => {
        const point = LOCALITY_CENTERS[locality];
        return [point.latitude, point.longitude];
      }));
      currentMap.fitBounds(localityBounds, { padding: [54, 54], maxZoom: 12.5, animate: true });
      return;
    }
    currentMap.fitBounds(L.latLngBounds(points.map(({ latitude, longitude }) => [latitude, longitude])), {
      padding: [48, 48], maxZoom: 13, animate: true,
    });
  }, [markerLocalities, selectedMatch, filters.includeMatches]);

  const updateFilter = (name, value) => setFilters((current) => ({ ...current, [name]: value }));
  const clearFilters = () => {
    setFilters({ ...DEFAULT_MAP_FILTERS });
    setSelectedMatchId('');
  };
  const chooseMatch = (match) => {
    setSelectedMatchId(match.request.id);
    const destination = match.request.locality;
    const firstDonorLocality = getMatchAllocations(match).find(({ donation }) => LOCALITY_CENTERS[donation.locality])?.donation.locality;
    setSelectedLocality(LOCALITY_CENTERS[destination] ? destination : firstDonorLocality ?? '');
  };
  const openSmartMatch = (match) => navigate('/matches', { state: { requestId: match.request.id } });

  return (
    <div className="relief-page">
      <div className="heading relief-heading">
        <div><div className="eyebrow">LUCKNOW · COMMUNITY SNAPSHOT</div><h1>Relief map</h1><p>See winter supplies, open needs and planned allocations by approximate locality.</p></div>
      </div>

      <section className="relief-stats" aria-label="Filtered relief totals">
        <MapStat label="Available" value={aggregated.stats.availableUnits} tone="supply" icon={PackageCheck} />
        <MapStat label="Still needed" value={aggregated.stats.outstandingUnits} tone="need" icon={AlertCircle} />
        <MapStat label="Reserved" value={aggregated.stats.reservedUnits} tone="reserved" icon={Layers3} />
        <MapStat label="Delivered" value={aggregated.stats.deliveredUnits} tone="delivered" icon={Check} />
        <MapStat label="Active deliveries" value={aggregated.stats.activeDeliveries} tone="transit" icon={Truck} unit={aggregated.stats.activeDeliveries === 1 ? 'trip' : 'trips'} />
      </section>

      <section className="panel relief-filter-panel" aria-label="Relief map filters">
        <div className="relief-filter-heading"><span><Layers3 size={16} /> Map layers and filters</span><button type="button" className="text-button" onClick={clearFilters}><FilterX size={14} /> Clear filters</button></div>
        <div className="relief-filter-controls">
          <label className="relief-select"><span>Category</span><select value={filters.category} onChange={(event) => updateFilter('category', event.target.value)}><option value="All">All categories</option>{categories.map((category) => <option key={category}>{category}</option>)}</select><ChevronDown size={14} /></label>
          <label className="relief-select"><span>Locality</span><select value={filters.locality} onChange={(event) => updateFilter('locality', event.target.value)}><option value="All">All localities</option>{MAP_LOCALITIES.map((locality) => <option key={locality}>{locality}</option>)}</select><ChevronDown size={14} /></label>
          <label className="relief-select"><span>Urgency</span><select value={filters.urgency} onChange={(event) => updateFilter('urgency', event.target.value)}><option value="All">All urgency levels</option><option>HIGH</option><option>MEDIUM</option><option>LOW</option></select><ChevronDown size={14} /></label>
          <button type="button" className="btn btn-outline btn-sm relief-fit" onClick={fitResults} disabled={!map || mapUnavailable || manualListFallback}><Crosshair size={14} /> Fit map to results</button>
        </div>
        <div className="relief-layer-toggles">
          <LayerToggle label="Available donations" checked={filters.includeDonations} onChange={(value) => updateFilter('includeDonations', value)} tone="supply" />
          <LayerToggle label="Outstanding requests" checked={filters.includeRequests} onChange={(value) => updateFilter('includeRequests', value)} tone="need" />
          <LayerToggle label="Active deliveries" checked={filters.includeDeliveries} onChange={(value) => updateFilter('includeDeliveries', value)} tone="transit" />
          <LayerToggle label="Recommended matches" checked={filters.includeMatches} onChange={(value) => updateFilter('includeMatches', value)} tone="match" />
        </div>
      </section>

      <div className="relief-map-grid">
        <section className="panel relief-map-panel">
          <div className="relief-map-topline"><div><h2>Winter relief across Lucknow</h2><p>Hover for a summary or select a marker for the locality breakdown.</p></div><div className="relief-map-topline-actions"><button type="button" className="relief-list-toggle" onClick={() => setManualListFallback((current) => !current)} disabled={mapUnavailable} aria-pressed={showLocalityList}>{manualListFallback ? <MapPin size={13} /> : <List size={13} />}{mapUnavailable ? 'Locality list active' : manualListFallback ? 'Show interactive map' : 'Use locality list'}</button><span className="relief-map-count">{markerLocalities.length} {markerLocalities.length === 1 ? 'locality' : 'localities'}</span></div></div>
          <div className={`relief-map-canvas-wrap ${showLocalityList ? 'with-fallback' : ''}`}>
            <div className="relief-map-canvas" ref={mapHost} aria-label="Interactive map of relief supply and demand in Lucknow" style={showLocalityList ? { display: 'none' } : undefined} />
            {!(showLocalityList || tilesLoaded) && <div className="relief-map-loading-overlay" role="status" aria-live="polite"><span className="relief-loading-icon"><MapPin size={17} /></span><b>{map ? 'Loading OpenStreetMap tiles' : 'Loading interactive map'}</b><span>The locality details remain available while the map loads.</span></div>}
            {!showLocalityList && !markerLocalities.length && <div className="relief-map-empty"><CircleHelp size={19} /><b>{Object.values(filters).some((value) => typeof value === 'boolean' && value) ? 'No locations match these filters' : 'All map layers are hidden'}</b><span>Turn on a layer or adjust the filters to see locality markers.</span></div>}
            {showLocalityList && <MapFallback
              title={tileFailure ? 'Map tiles unavailable' : mapError ? 'Interactive map unavailable' : 'Locality list view'}
              error={mapError || (tileFailure ? 'OpenStreetMap tiles could not be loaded. Snapshot data remains available in this locality list.' : 'The interactive map is hidden. Choose “Show interactive map” to return to it.')}
              localities={markerLocalities}
              unknown={{ ...aggregated.unknown, recordCount: aggregated.visualization.unknownRecordCount }}
              selectedLocality={activeLocality?.locality}
              onSelect={setSelectedLocality}
              matches={aggregated.visualization.matches}
              selectedMatchId={selectedMatchId}
              onChooseMatch={chooseMatch}
            />}
          </div>
          {showLocalityList && <div className="relief-fallback-attribution"><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">&copy; OpenStreetMap contributors</a></div>}
          <MapLegend />
          {selectedMatch && <div className="relief-link-note"><GitCompareArrows size={14} /><span>Dashed lines show approximate allocation links between localities, not actual driving routes.</span></div>}
          <div className="relief-map-footer"><a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noreferrer">Report a map issue <ArrowRight size={12} /></a></div>
        </section>

        <aside className="panel relief-detail-panel" aria-live="polite">
          {activeLocality ? (
            <LocalityDetails
              locality={activeLocality}
              selectedMatchId={selectedMatchId}
              onChooseMatch={chooseMatch}
              onOpenMatch={openSmartMatch}
            />
          ) : <div className="relief-no-selection"><MapPin size={22} /><b>Select a locality</b><p>Choose a marker or a locality in the fallback list to see its supply and demand.</p></div>}
        </aside>
      </div>
    </div>
  );
}

function MapStat({ label, value, tone, icon: Icon, unit = 'units' }) {
  return <div className={`relief-stat ${tone}`}><span className="relief-stat-icon"><Icon size={15} /></span><span className="relief-stat-label">{label}</span><b>{quantity(value)}<small>{unit}</small></b></div>;
}

function LayerToggle({ label, checked, onChange, tone }) {
  return <label className={`relief-layer-toggle ${tone}`}><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} /><span className="relief-toggle-track"><i /></span><span>{label}</span></label>;
}

function MapLegend() {
  return <div className="relief-legend" aria-label="Map legend">
    <span><i className="legend-swatch supply" />Available units</span>
    <span><i className="legend-swatch need" />Outstanding need</span>
    <span><i className="legend-swatch urgent" />High urgency</span>
    <span><i className="legend-swatch transit" />Reserved / active delivery</span>
    <span><i className="legend-swatch delivered" />Delivered units</span>
  </div>;
}

function MapFallback({ title, error, localities, unknown, selectedLocality, onSelect, matches, selectedMatchId, onChooseMatch }) {
  return <div className="relief-map-fallback" role="status">
    <div className="relief-fallback-message" role="alert"><AlertCircle size={18} /><div><b>{title}</b><p>{error}</p><small>The list below provides the same locality summaries without the interactive map.</small></div></div>
    {localities.length ? <div className="relief-fallback-list" aria-label="Relief activity by locality">
      {localities.map((locality) => <button type="button" key={locality.locality} className={`relief-fallback-row ${selectedLocality === locality.locality ? 'active' : ''}`} onClick={() => onSelect(locality.locality)}>
        <span className="relief-fallback-place"><MapPin size={14} /><b>{locality.locality}</b>{locality.highPriorityRequirements.length > 0 && <i>High priority</i>}</span>
        <span><b>{quantity(locality.availableUnits)}</b> available · <b>{quantity(locality.outstandingUnits)}</b> needed · <b>{quantity(locality.reservedUnits)}</b> reserved</span>
      </button>)}
    </div> : <p className="relief-fallback-empty">No locations match these filters.</p>}
    {unknown.recordCount > 0 && <p className="relief-unknown-note">{unknown.recordCount} record{unknown.recordCount === 1 ? '' : 's'} at an unmapped locality remain in the filtered totals. No coordinates are shown.</p>}
    {matches.length > 0 && <div className="relief-fallback-matches"><b>Recommended matches</b>{matches.map((match) => <button type="button" key={match.request.id} className={selectedMatchId === match.request.id ? 'active' : ''} onClick={() => onChooseMatch(match)}>{match.request.ngo} · {quantity(match.totalAllocatedQuantity)} units <ArrowRight size={13} /></button>)}</div>}
  </div>;
}

function LocalityDetails({ locality, selectedMatchId, onChooseMatch, onOpenMatch }) {
  const categoriesForPanel = Object.entries(locality.categoryBreakdown)
    .filter(([, values]) => values.availableUnits + values.outstandingUnits + values.reservedUnits + values.deliveredUnits > 0);
  return <>
    <div className="relief-detail-heading"><span className="relief-detail-icon"><MapPin size={18} /></span><div><span className="eyebrow">APPROXIMATE LOCALITY</span><h2>{locality.locality}</h2></div><span className="relief-detail-pin">MAP CENTER</span></div>
    <div className="relief-balance-grid">
      <Balance label="Available donation" value={locality.availableUnits} tone="supply" />
      <Balance label="Outstanding need" value={locality.outstandingUnits} tone="need" />
      <Balance label="Reserved" value={locality.reservedUnits} tone="reserved" />
      <Balance label="Delivered" value={locality.deliveredUnits} tone="delivered" />
    </div>
    <DetailSection title="Category breakdown" count={categoriesForPanel.length} empty="No category balances in this view.">
      {categoriesForPanel.length > 0 && <div className="relief-category-table-wrap"><table className="relief-category-table"><thead><tr><th>Category</th><th>Available</th><th>Need</th><th>Reserved</th><th>Delivered</th></tr></thead><tbody>
        {categoriesForPanel.map(([category, values]) => <tr key={category}><th scope="row">{category}</th><td>{quantity(values.availableUnits)}</td><td>{quantity(values.outstandingUnits)}</td><td>{quantity(values.reservedUnits)}</td><td>{quantity(values.deliveredUnits)}</td></tr>)}
      </tbody></table></div>}
    </DetailSection>
    <DetailSection title="Open NGO requests" count={locality.openRequests.length} empty="No open requests in this locality.">
      {locality.openRequests.length > 0 && <div className="relief-request-list">{locality.openRequests.map((request) => <div className="relief-request-row" key={request.id}>
        <span><b>{request.ngo}</b><small>{request.category} · {quantity(request.remainingQuantity)} still needed</small></span>
        <span className={`relief-urgency ${request.urgency.toLowerCase()}`}>{request.urgency === 'HIGH' && <AlertCircle size={12} />}{request.urgency}</span>
      </div>)}</div>}
    </DetailSection>
    <DetailSection title="High-priority needs" count={locality.highPriorityRequirements.length} empty="No outstanding high-priority needs here.">
      {locality.highPriorityRequirements.length > 0 && <div className="relief-high-list">{locality.highPriorityRequirements.map((request) => <div key={request.id}><AlertCircle size={14} /><span><b>{request.ngo}</b><small>{quantity(request.remainingQuantity)} {request.category.toLowerCase()} units outstanding</small></span></div>)}</div>}
    </DetailSection>
    <DetailSection title="Active deliveries" count={locality.activeDeliveries.length} empty="No active delivery allocations in this locality.">
      {locality.activeDeliveries.length > 0 && <div className="relief-delivery-list">{locality.activeDeliveries.map((delivery) => <div key={delivery.id}><Truck size={14} /><span><b>{delivery.category} · {quantity(delivery.remainingDeliveryQuantity)} units</b><small>{displayLocality(delivery.pickupLocality)} to {displayLocality(delivery.destinationLocality)} · approximate allocation</small></span></div>)}</div>}
    </DetailSection>
    <DetailSection title="Recommended matches" count={locality.relevantMatches.length} empty="No recommended allocations involve this locality.">
      {locality.relevantMatches.length > 0 && <div className="relief-match-list">{locality.relevantMatches.map((match) => {
        const allocations = getMatchAllocations(match);
        const total = match.totalAllocatedQuantity ?? allocations.reduce((sum, allocation) => sum + allocation.allocatedQuantity, 0);
        return <div className={`relief-match-row ${selectedMatchId === match.request.id ? 'active' : ''}`} key={match.request.id}>
          <button type="button" className="relief-match-select" onClick={() => onChooseMatch(match)} aria-pressed={selectedMatchId === match.request.id}>
            <span className="relief-match-select-top"><b>{match.request.ngo}</b><strong>{getMatchCoverage(match)}% coverage</strong></span>
            <small>{quantity(total)} {match.request.category.toLowerCase()} units · {allocations.length} {allocations.length === 1 ? 'donor' : 'donors'} · {match.status === 'PARTIAL_MATCH' ? 'partial plan' : 'full plan'}</small>
          </button>
          {selectedMatchId === match.request.id && <>
            <div className="relief-map-allocations"><span className="relief-allocation-caption">Approximate allocation links</span>{allocations.map((allocation) => <div key={allocation.donationId}><span>{displayLocality(allocation.donation.locality)}{allocation.donation.locality === match.request.locality && LOCALITY_CENTERS[match.request.locality] ? ' · same locality' : ''}</span><b>{quantity(allocation.allocatedQuantity)} units</b></div>)}
              {!LOCALITY_CENTERS[match.request.locality] && <small>Request locality is unmapped; no destination point is drawn.</small>}
            </div>
            <button type="button" className="btn btn-primary btn-sm relief-smart-link" onClick={() => onOpenMatch(match)}>Open Smart Match <ArrowRight size={14} /></button>
          </>}
        </div>;
      })}</div>}
    </DetailSection>
  </>;
}

function Balance({ label, value, tone }) {
  return <div className={`relief-balance ${tone}`}><span>{label}</span><b>{quantity(value)}<small> units</small></b></div>;
}

function DetailSection({ title, count, empty, children }) {
  return <section className="relief-detail-section"><div className="relief-section-heading"><h3>{title}</h3><span>{quantity(count)}</span></div>{count === 0 ? <p className="relief-section-empty">{empty}</p> : children}</section>;
}

