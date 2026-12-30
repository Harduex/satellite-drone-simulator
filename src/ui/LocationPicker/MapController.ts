import { setOptions, importLibrary } from "@googlemaps/js-api-loader";
import type { FlightNavigationSnapshot } from '../../store/droneSlice';
import { colors } from '../theme';
import { parseCoordinates } from './coordinateParser';

type PlacePredictionLike = {
  text?: { text?: string };
  mainText?: { text?: string };
  secondaryText?: { text?: string };
  toPlace: () => {
    fetchFields: (opts: { fields: string[] }) => Promise<unknown>;
    location?: { lat: number | (() => number); lng: number | (() => number) } | null;
    displayName?: string | null;
    formattedAddress?: string | null;
  };
};

type AutocompleteSuggestionApi = {
  fetchAutocompleteSuggestions: (request: {
    input: string;
    sessionToken?: unknown;
  }) => Promise<{ suggestions?: Array<{ placePrediction?: PlacePredictionLike | null }> }>;
};

let mapsOptionsConfigured = false;

export class MapController {
  private map: google.maps.Map | null = null;
  private marker: google.maps.marker.AdvancedMarkerElement | null = null;
  private geocoder: google.maps.Geocoder | null = null;
  private flightMode = false;
  private destroyed = false;
  private droneMarker: google.maps.marker.AdvancedMarkerElement | null = null;
  private homeMarker: google.maps.marker.AdvancedMarkerElement | null = null;
  private trail: google.maps.Polyline | null = null;
  private droneArrow: HTMLElement | null = null;
  private homeEl: HTMLElement | null = null;
  private container: HTMLElement | null = null;
  private searchInput: HTMLInputElement | null = null;
  private dropdownEl: HTMLDivElement | null = null;
  private sessionToken: unknown = null;
  private suggestions: PlacePredictionLike[] = [];
  private activeIndex = -1;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private requestGeneration = 0;
  private cleanupAutocomplete: (() => void) | null = null;
  onLocationSelect:
    | ((location: { lat: number; lng: number; name: string }) => void)
    | null = null;

  async init(
    container: HTMLElement,
    apiKey: string,
    searchInput: HTMLInputElement,
    initialCenter?: { lat: number; lng: number },
    initialSelection?: { lat: number; lng: number; name: string },
  ): Promise<boolean> {
    if (!mapsOptionsConfigured) {
      setOptions({ key: apiKey, v: "weekly" });
      mapsOptionsConfigured = true;
    }

    await importLibrary("maps");
    await Promise.all([
      importLibrary("places"),
      importLibrary("marker"),
      importLibrary("elevation"),
      importLibrary("geocoding"),
    ]);
    // React can dispose the picker while the Maps libraries are still loading.
    if (this.destroyed) return false;

    this.container = container;
    this.map = new google.maps.Map(container, {
      center: initialCenter ?? { lat: 48.8584, lng: 2.2945 }, // Eiffel Tower default
      zoom: 15,
      mapTypeId: "satellite",
      disableDefaultUI: true,
      zoomControl: true,
      mapId: "fpvsim-map",
      minZoom: 3,
      maxZoom: 21,
    });

    if (initialSelection) {
      this.setMarker(initialSelection.lat, initialSelection.lng);
      this.flyTo(initialSelection.lat, initialSelection.lng, 16);
      this.onLocationSelect?.(initialSelection);
    }

    // Click to select spawn point
    this.map!.addListener("click", (e: google.maps.MapMouseEvent) => {
      if (this.flightMode) return;
      if (!e.latLng) return;
      const lat = e.latLng.lat();
      const lng = e.latLng.lng();
      this.setMarker(lat, lng);
      this.onLocationSelect?.({
        lat,
        lng,
        name: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
      });
    });

    // Places API (New) AutocompleteSuggestion
    this.setupPlacesAutocomplete(searchInput);
    return true;
  }

  private getSuggestionApi(): AutocompleteSuggestionApi | null {
    if (typeof google === 'undefined') return null;
    const places = google.maps?.places as
      | (typeof google.maps.places & { AutocompleteSuggestion?: AutocompleteSuggestionApi })
      | undefined;
    const api = places?.AutocompleteSuggestion;
    return api && typeof api.fetchAutocompleteSuggestions === 'function' ? api : null;
  }

  private createSessionToken(): unknown {
    if (typeof google === 'undefined') return undefined;
    const TokenCtor = (
      google.maps?.places as
        | (typeof google.maps.places & { AutocompleteSessionToken?: new () => unknown })
        | undefined
    )?.AutocompleteSessionToken;
    return typeof TokenCtor === 'function' ? new TokenCtor() : undefined;
  }

  private setupPlacesAutocomplete(searchInput: HTMLInputElement): void {
    this.searchInput = searchInput;
    searchInput.setAttribute('autocomplete', 'off');

    const dropdown = document.createElement('div');
    dropdown.setAttribute('role', 'listbox');
    dropdown.setAttribute('aria-label', 'Place suggestions');
    Object.assign(dropdown.style, {
      position: 'fixed',
      zIndex: '10000',
      display: 'none',
      maxHeight: '240px',
      overflowY: 'auto',
      background: 'var(--color-surface-container-low, #1c1c1f)',
      border: '1px solid var(--color-outline-variant, #2b2b30)',
      borderRadius: 'var(--radius-control, 2px)',
      boxShadow: 'var(--shadow-panel, 0 8px 24px rgba(0, 0, 0, 0.45))',
      color: 'var(--color-on-surface, #f0eeeb)',
      fontFamily: 'var(--font-body, sans-serif)',
      fontSize: '13px',
    });
    document.body.appendChild(dropdown);
    this.dropdownEl = dropdown;

    const onInput = () => {
      if (this.destroyed || this.flightMode) return;
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      const query = searchInput.value.trim();
      if (query.length < 2 || parseCoordinates(query)) {
        this.requestGeneration++;
        this.hideSuggestions();
        return;
      }
      const gen = ++this.requestGeneration;
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        void this.fetchSuggestions(query, gen);
      }, 220);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!this.dropdownEl || this.dropdownEl.style.display === 'none' || this.suggestions.length === 0) {
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.setActiveSuggestion((this.activeIndex + 1) % this.suggestions.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.setActiveSuggestion(
          this.activeIndex <= 0 ? this.suggestions.length - 1 : this.activeIndex - 1,
        );
      } else if (e.key === 'Enter' && this.activeIndex >= 0) {
        e.preventDefault();
        const chosen = this.suggestions[this.activeIndex];
        if (chosen) void this.selectSuggestion(chosen);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.hideSuggestions();
      }
    };

    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (target === searchInput || dropdown.contains(target)) return;
      this.hideSuggestions();
    };

    const onReposition = () => {
      if (this.dropdownEl && this.dropdownEl.style.display !== 'none') {
        this.positionDropdown();
      }
    };

    searchInput.addEventListener('input', onInput);
    searchInput.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onDocMouseDown);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);

    this.cleanupAutocomplete = () => {
      searchInput.removeEventListener('input', onInput);
      searchInput.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onDocMouseDown);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
    };
  }

  private async fetchSuggestions(query: string, generation: number): Promise<void> {
    const api = this.getSuggestionApi();
    if (!api || this.destroyed || this.flightMode) return;

    if (!this.sessionToken) {
      this.sessionToken = this.createSessionToken();
    }

    try {
      const request: { input: string; sessionToken?: unknown } = { input: query };
      if (this.sessionToken) request.sessionToken = this.sessionToken;
      const response = await api.fetchAutocompleteSuggestions(request);
      if (this.destroyed || this.flightMode || generation !== this.requestGeneration) return;

      const predictions = (response?.suggestions ?? [])
        .map((s) => s.placePrediction)
        .filter((p): p is PlacePredictionLike => Boolean(p));

      if (predictions.length === 0) {
        this.hideSuggestions();
        return;
      }

      this.suggestions = predictions;
      this.activeIndex = -1;
      this.renderSuggestions();
    } catch (err) {
      console.warn('Places autocomplete failed:', err);
      if (generation === this.requestGeneration) {
        this.hideSuggestions();
      }
    }
  }

  private renderSuggestions(): void {
    const dropdown = this.dropdownEl;
    if (!dropdown) return;
    dropdown.innerHTML = '';

    this.suggestions.forEach((prediction, index) => {
      const item = document.createElement('div');
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', index === this.activeIndex ? 'true' : 'false');
      Object.assign(item.style, {
        padding: '9px 12px',
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: '2px',
        borderBottom:
          index < this.suggestions.length - 1
            ? '1px solid var(--color-outline-variant, #2b2b30)'
            : 'none',
        background:
          index === this.activeIndex
            ? 'var(--color-surface-container-high, #2b2b30)'
            : 'transparent',
      });

      const primary = document.createElement('span');
      primary.textContent =
        prediction.mainText?.text ?? prediction.text?.text ?? '';
      Object.assign(primary.style, {
        color:
          index === this.activeIndex
            ? 'var(--color-primary, #ffbd70)'
            : 'var(--color-on-surface, #f0eeeb)',
        fontWeight: '500',
        lineHeight: '1.3',
      });
      item.appendChild(primary);

      const secondaryText = prediction.secondaryText?.text;
      if (secondaryText) {
        const secondary = document.createElement('span');
        secondary.textContent = secondaryText;
        Object.assign(secondary.style, {
          color: 'var(--color-on-surface-muted, #9a9894)',
          fontSize: '11px',
          lineHeight: '1.3',
        });
        item.appendChild(secondary);
      }

      item.addEventListener('mouseenter', () => {
        this.setActiveSuggestion(index);
      });
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        void this.selectSuggestion(prediction);
      });

      dropdown.appendChild(item);
    });

    dropdown.style.display = 'block';
    this.positionDropdown();
  }

  private setActiveSuggestion(index: number): void {
    this.activeIndex = index;
    const dropdown = this.dropdownEl;
    if (!dropdown) return;
    Array.from(dropdown.children).forEach((child, i) => {
      const el = child as HTMLElement;
      const active = i === index;
      el.setAttribute('aria-selected', active ? 'true' : 'false');
      el.style.background = active
        ? 'var(--color-surface-container-high, #2b2b30)'
        : 'transparent';
      const primary = el.firstElementChild as HTMLElement | null;
      if (primary) {
        primary.style.color = active
          ? 'var(--color-primary, #ffbd70)'
          : 'var(--color-on-surface, #f0eeeb)';
      }
    });
  }

  private positionDropdown(): void {
    const dropdown = this.dropdownEl;
    const input = this.searchInput;
    if (!dropdown || !input) return;

    const anchor = input.closest('label') ?? input;
    const rect = anchor.getBoundingClientRect();
    const gap = 4;
    const spaceBelow = window.innerHeight - rect.bottom - gap;
    const spaceAbove = rect.top - gap;
    const openAbove = spaceBelow < 220 && spaceAbove > spaceBelow;

    dropdown.style.left = `${Math.round(rect.left)}px`;
    dropdown.style.width = `${Math.round(rect.width)}px`;
    if (openAbove) {
      dropdown.style.top = '';
      dropdown.style.bottom = `${Math.round(window.innerHeight - rect.top + gap)}px`;
      dropdown.style.maxHeight = `${Math.max(120, Math.min(260, Math.floor(spaceAbove - 8)))}px`;
    } else {
      dropdown.style.bottom = '';
      dropdown.style.top = `${Math.round(rect.bottom + gap)}px`;
      dropdown.style.maxHeight = `${Math.max(120, Math.min(260, Math.floor(spaceBelow - 8)))}px`;
    }
  }

  private hideSuggestions(): void {
    this.suggestions = [];
    this.activeIndex = -1;
    if (this.dropdownEl) {
      this.dropdownEl.style.display = 'none';
      this.dropdownEl.innerHTML = '';
    }
  }

  private async selectSuggestion(prediction: PlacePredictionLike): Promise<void> {
    this.requestGeneration++;
    this.hideSuggestions();

    try {
      const place = prediction.toPlace();
      await place.fetchFields({ fields: ['location', 'displayName', 'formattedAddress'] });
      if (this.destroyed || !place.location) return;

      const lat =
        typeof place.location.lat === 'function' ? place.location.lat() : place.location.lat;
      const lng =
        typeof place.location.lng === 'function' ? place.location.lng() : place.location.lng;
      const name =
        place.displayName ||
        place.formattedAddress ||
        prediction.text?.text ||
        `${lat.toFixed(4)}, ${lng.toFixed(4)}`;

      if (this.searchInput) {
        this.searchInput.value = place.formattedAddress || name;
      }
      this.sessionToken = null;
      this.setMarker(lat, lng);
      this.flyTo(lat, lng, 16);
      this.onLocationSelect?.({ lat, lng, name });
    } catch (err) {
      console.warn('Failed to fetch place details:', err);
    }
  }

  async locateQuery(query: string): Promise<{ lat: number; lng: number; name: string }> {
    const trimmed = query.trim();
    if (!trimmed) {
      throw new Error("Query cannot be empty");
    }
    this.requestGeneration++;
    this.hideSuggestions();

    // 1. Try coordinate parsing
    const parsed = parseCoordinates(trimmed);
    if (parsed) {
      this.setMarker(parsed.lat, parsed.lng);
      this.flyTo(parsed.lat, parsed.lng, 16);
      const loc = {
        lat: parsed.lat,
        lng: parsed.lng,
        name: parsed.formatted,
      };
      this.onLocationSelect?.(loc);
      return loc;
    }

    // 2. Geocode address with google.maps.Geocoder
    if (!this.geocoder && typeof google !== 'undefined' && google.maps?.Geocoder) {
      this.geocoder = new google.maps.Geocoder();
    }
    if (!this.geocoder) {
      throw new Error("Geocoder not available");
    }

    return new Promise((resolve, reject) => {
      this.geocoder!.geocode({ address: trimmed }, (results, status) => {
        if (status === 'OK' && results && results[0]?.geometry?.location) {
          const first = results[0];
          const lat = first.geometry.location.lat();
          const lng = first.geometry.location.lng();
          const name = first.formatted_address || trimmed;
          this.setMarker(lat, lng);
          this.flyTo(lat, lng, 16);
          const loc = { lat, lng, name };
          this.onLocationSelect?.(loc);
          resolve(loc);
        } else {
          reject(new Error("Location not found"));
        }
      });
    });
  }

  setFlightMode(enabled: boolean): void {
    this.flightMode = enabled;
    if (enabled) {
      this.requestGeneration++;
      if (this.debounceTimer) {
        clearTimeout(this.debounceTimer);
        this.debounceTimer = null;
      }
      this.hideSuggestions();
    }
    this.map?.setOptions({
      disableDefaultUI: true, zoomControl: !enabled, gestureHandling: enabled ? 'none' : 'auto',
      keyboardShortcuts: !enabled, clickableIcons: !enabled, heading: 0, tilt: 0,
    });
    if (this.marker) this.marker.map = enabled ? null : this.map;
    if (!enabled) {
      if (this.droneMarker) this.droneMarker.map = null;
      if (this.homeMarker) this.homeMarker.map = null;
      this.trail?.setMap(null);
      if (this.container) this.container.style.transform = '';
    } else {
      this.map?.setZoom(17);
    }
  }

  updateFlight(navigation: FlightNavigationSnapshot): void {
    if (!this.map || !this.flightMode) return;
    if (!this.droneMarker) {
      this.droneArrow = document.createElement('div');
      // Advanced markers move content into Google's shadow root, outside app CSS.
      Object.assign(this.droneArrow.style, { width: '24px', height: '24px', transformOrigin: 'center' });
      this.droneArrow.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 21 21 12 17 3 21Z" fill="${colors.secondary}" stroke="${colors.surface}" stroke-width="2"/></svg>`;
      this.droneMarker = new google.maps.marker.AdvancedMarkerElement({
        content: this.droneArrow, title: 'Drone', zIndex: 2,
      });
      const home = document.createElement('div');
      Object.assign(home.style, { width: '22px', height: '22px', display: 'grid', placeItems: 'center',
        background: colors.surface, color: colors.primary, border: `2px solid ${colors.primary}`,
        borderRadius: '50%', font: '700 11px sans-serif' });
      home.textContent = 'H';
      this.homeEl = home;
      this.homeMarker = new google.maps.marker.AdvancedMarkerElement({ content: home, title: 'Home' });
      this.trail = new google.maps.Polyline({ strokeColor: colors.secondary, strokeOpacity: 0.85,
        strokeWeight: 2, clickable: false });
    }
    this.droneMarker.map = this.map;
    this.droneMarker.position = navigation.position;
    // The marker sits inside the map, which is rotated by -heading; counter-rotate so it always points up (forward).
    // Advanced markers anchor bottom-centre; translate so the arrow's centre is on the point, then rotate about it.
    this.droneArrow!.style.transform = `translateY(50%) rotate(${navigation.heading}deg)`;
    this.homeMarker!.map = this.map;
    this.homeMarker!.position = navigation.home;
    this.homeEl!.style.transform = `translateY(50%) rotate(${navigation.heading}deg)`;
    this.trail!.setMap(this.map);
    this.trail!.setPath([...navigation.trail]);
    if (this.container) this.container.style.transform = `rotate(${-navigation.heading}deg)`;
    this.map.moveCamera({ center: navigation.position });
  }

  setMarker(lat: number, lng: number): void {
    if (!this.map) return;
    if (this.marker) {
      this.marker.position = { lat, lng };
    } else {
      this.marker = new google.maps.marker.AdvancedMarkerElement({
        map: this.map,
        position: { lat, lng },
      });
    }
  }

  flyTo(lat: number, lng: number, zoom: number): void {
    this.map?.panTo({ lat, lng });
    this.map?.setZoom(zoom);
  }

  goToCurrentLocation(): Promise<{ lat: number; lng: number }> {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error("Geolocation not supported"));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const lat = pos.coords.latitude;
          const lng = pos.coords.longitude;
          this.setMarker(lat, lng);
          this.flyTo(lat, lng, 16);
          this.onLocationSelect?.({
            lat,
            lng,
            name: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
          });
          resolve({ lat, lng });
        },
        (err) => reject(err),
        { enableHighAccuracy: true, timeout: 10000 },
      );
    });
  }

  destroy(): void {
    this.destroyed = true;
    this.requestGeneration++;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.cleanupAutocomplete?.();
    this.cleanupAutocomplete = null;
    this.hideSuggestions();
    this.dropdownEl?.remove();
    this.dropdownEl = null;
    this.searchInput = null;
    this.sessionToken = null;
    this.onLocationSelect = null;
    this.geocoder = null;
    if (this.map && typeof google !== 'undefined') {
      google.maps?.event?.clearInstanceListeners(this.map);
    }
    if (this.marker) this.marker.map = null;
    if (this.droneMarker) this.droneMarker.map = null;
    if (this.homeMarker) this.homeMarker.map = null;
    this.trail?.setMap(null);
    this.map = null;
    this.marker = null;
  }
}
