'use strict';

function mountDeviceMap(previous) {
  const locationFilter = document.querySelector('#map-location');
  locationFilter.addEventListener('change', () => locationFilter.form.requestSubmit());
  const canvas = document.querySelector('#device-map');
  const bounds = L.latLngBounds([6.75, 68.09], [37.08, 97.42]);
  const map = L.map(canvas, { scrollWheelZoom: false, maxZoom: 19, zoomSnap: 0.1,
    zoomAnimation: false });
  const padding = L.point(12, 12);
  const sites = Array.from(document.querySelectorAll('.gis-site'), site => ({
    site,
    point: L.latLng(Number(site.dataset.latitude), Number(site.dataset.longitude)),
    count: Number(site.dataset.count)
  }));
  let latitude = 0, longitude = 0, count = 0;
  for (const site of sites) {
    latitude += site.point.lat * site.count;
    longitude += site.point.lng * site.count;
    count += site.count;
  }
  const centroid = count ? L.latLng(latitude / count, longitude / count) : null;

  function frameMap() {
    if (!centroid) {
      map.setMinZoom(map.getBoundsZoom(bounds, false, padding.multiplyBy(2)));
      map.fitBounds(bounds, { padding, animate: false });
      return;
    }
    const center = map.project(centroid, 0);
    let width = 0, height = 0;
    for (const { point } of sites) {
      const offset = map.project(point, 0).subtract(center);
      width = Math.max(width, 2 * Math.abs(offset.x));
      height = Math.max(height, 2 * Math.abs(offset.y));
    }
    // Leave room on both sides for the full pin and a margin.
    const size = map.getSize();
    const scale = Math.min(width ? Math.max(1, size.x - 60) / width : Infinity,
      height ? Math.max(1, size.y - 60) / height : Infinity);
    const zoom = Math.min(16, Math.floor(10 * Math.log2(scale)) / 10);
    map.setView(centroid, zoom, { animate: false });
  }
  if (previous) map.setView(previous.center, previous.zoom);
  else frameMap();
  let popupIp = '';
  map.attributionControl.setPrefix(false);
  const notice = document.querySelector('#tile-notice');
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
    referrerPolicy: 'strict-origin-when-cross-origin',
    maxZoom: 19, noWrap: true
  }).on('loading', () => { notice.hidden = true; })
    .on('tileerror', () => { notice.hidden = false; })
    .addTo(map);

  for (const { site, point } of sites) {
    const icon = L.divIcon({
      className: 'gis-marker',
      html: site.content.querySelector('.gis-pin').cloneNode(true),
      iconSize: [34, 34], iconAnchor: [17, 17], popupAnchor: [0, -15]
    });
    const marker = L.marker(point, { icon, title: site.dataset.title }).addTo(map);
    const details = site.content.querySelector('.gis-popup');
    marker.bindPopup(details, { minWidth: 160, maxWidth: 290, maxHeight: 240 });
    const sections = [...details.querySelectorAll('.gis-detail')];
    const picker = details.querySelector('select');
    const selectedIp = () => sections[picker?.selectedIndex || 0]?.dataset.ip;
    marker.on('popupopen', () => { popupIp = selectedIp(); });
    marker.on('popupclose', () => { popupIp = ''; });
    if (picker) {
      const devices = details.querySelectorAll('.gis-detail');
      picker.addEventListener('change', () => {
        devices.forEach((device, index) => { device.hidden = index !== picker.selectedIndex; });
        popupIp = selectedIp();
        marker.getPopup().update();
        picker.focus({ preventScroll: true });
      });
      marker.on('popupopen', () => picker.focus({ preventScroll: true }));
    }
    const restoreIndex = sections.findIndex(section => section.dataset.ip === previous?.popupIp);
    if (restoreIndex >= 0) {
      if (picker) {
        picker.selectedIndex = restoreIndex;
        sections.forEach((section, index) => { section.hidden = index !== restoreIndex; });
      }
      marker.getPopup().options.autoPan = false;
      marker.openPopup();
      marker.getPopup().options.autoPan = true;
    }
  }
  const observer = new ResizeObserver(() => map.invalidateSize({ pan: false }));
  observer.observe(canvas);
  return { state: () => ({ center: map.getCenter(), zoom: map.getZoom(), popupIp }),
    destroy: () => { observer.disconnect(); map.remove(); } };
}
