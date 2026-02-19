// Main Application Class
class OfflineMappingApp {
  constructor() {
    this.map = null;
    this.db = null;
    this.currentLegend = null;
    this.markers = new Map();
    this.legends = new Map();
    this.customFieldCounter = 0;
    this.currentMarker = null;
    this.isMeasuring = false;
    this.measurePoints = [];
    this.measureMarkers = [];
    this.measurePolyline = null;
    this.legendLayers = new Map();
    this.fullscreenLegendControl = null;
    this.fullscreenSearchMarker = null;
    this.defaultLegends = [];
    this.plotAllLegendsActive = false;
    this.markerLayer = null;
    this._legendIconCache = new Map();
    this._coordRafId = 0;
    this._pendingCoords = null;
    this.markerChunkSize = 200;
  }

  async init() {
    try {
      // Initialize database first
      await this.initDatabase();

      // Wait for Leaflet to be fully loaded
      if (typeof L === "undefined") {
        console.error("Leaflet not loaded");
        throw new Error("Leaflet library not loaded");
      }

      // Initialize map
      await this.initMap();

      // Load legends and setup UI
      await this.loadLegends();
      this.setupEventListeners();

      this.showToast("Application initialized successfully", "success");
      this.addActivityLog("Application initialized");
    } catch (error) {
      console.error("Initialization error:", error);
      this.showToast(
        "Failed to initialize application: " + error.message,
        "error",
      );
    }
  }

  async initDatabase() {
    try {
      // Check if IndexedDB is supported
      if (!window.indexedDB) {
        throw new Error("IndexedDB not supported");
      }

      // Use a fallback if idb is not available
      if (typeof idb !== "undefined") {
        this.db = await idb.openDB("OfflineMappingDB", 1, {
          upgrade(db) {
            // Legends store
            if (!db.objectStoreNames.contains("legends")) {
              db.createObjectStore("legends", { keyPath: "id" });
            }

            // Markers store
            if (!db.objectStoreNames.contains("markers")) {
              const markerStore = db.createObjectStore("markers", {
                keyPath: "id",
                autoIncrement: true,
              });
              markerStore.createIndex("legendId", "legendId");
              markerStore.createIndex("timestamp", "timestamp");
            }

            // Settings store
            if (!db.objectStoreNames.contains("settings")) {
              db.createObjectStore("settings", { keyPath: "key" });
            }
          },
        });
      } else {
        // Simple fallback storage
        this.db = {
          async get(store, key) {
            const data = JSON.parse(
              localStorage.getItem(`${store}_${key}`) || "null",
            );
            return data;
          },
          async put(store, data) {
            localStorage.setItem(`${store}_${data.id}`, JSON.stringify(data));
            return data.id;
          },
          async add(store, data) {
            const id = Date.now() + Math.random();
            data.id = id;
            localStorage.setItem(`${store}_${id}`, JSON.stringify(data));
            return id;
          },
          async getAll(store) {
            const items = [];
            for (let i = 0; i < localStorage.length; i++) {
              const key = localStorage.key(i);
              if (key.startsWith(store + "_")) {
                items.push(JSON.parse(localStorage.getItem(key)));
              }
            }
            return items;
          },
          async delete(store, id) {
            localStorage.removeItem(`${store}_${id}`);
          },
          async clear(store) {
            const keysToRemove = [];
            for (let i = 0; i < localStorage.length; i++) {
              const key = localStorage.key(i);
              if (key.startsWith(store + "_")) {
                keysToRemove.push(key);
              }
            }
            keysToRemove.forEach((key) => localStorage.removeItem(key));
          },
        };
      }

      console.log("Database initialized successfully");
    } catch (error) {
      console.error("Database initialization failed:", error);
      throw error;
    }
  }

  // Safe DB helpers: wrap idb calls and retry once if the DB connection was closing
  isDBClosingError(error) {
    return (
      error &&
      (error.name === "InvalidStateError" ||
        error.name === "InvalidAccessError") &&
      error.message &&
      /closing/i.test(error.message)
    );
  }

  async safeDBOperation(fn) {
    try {
      return await fn();
    } catch (err) {
      if (this.isDBClosingError(err)) {
        console.warn(
          "Database connection closing; reopening and retrying...",
          err,
        );
        try {
          await this.initDatabase();
          return await fn();
        } catch (err2) {
          console.error("Retry after re-opening DB failed:", err2);
          throw err2;
        }
      }
      throw err;
    }
  }

  // Convenience wrappers
  async dbGet(store, key) {
    return this.safeDBOperation(() => this.db.get(store, key));
  }
  async dbGetAll(store) {
    return this.safeDBOperation(() => this.db.getAll(store));
  }
  async dbPut(store, data) {
    return this.safeDBOperation(() => this.db.put(store, data));
  }
  async dbAdd(store, data) {
    return this.safeDBOperation(() => this.db.add(store, data));
  }
  async dbDelete(store, key) {
    return this.safeDBOperation(() => this.db.delete(store, key));
  }
  async dbClear(store) {
    return this.safeDBOperation(() => this.db.clear(store));
  }

  async initMap() {
    try {
      this.measurePoints = [];
      this.measureMarkers = [];
      this.measurePolyline = null;
      this.isMeasuring = false;

      this.map = L.map("map", {
        center: [28.6139, 77.209],
        zoom: 10,
        zoomControl: true,
        attributionControl: false,
        preferCanvas: true,
      });
      this.markerLayer = L.layerGroup().addTo(this.map);
      const mapContainer = document.getElementById("map");
      if (mapContainer) {
        mapContainer.style.background = "#f0f0f0";
      }
      let overlay = document.getElementById("mapOverlay");
      if (!overlay) {
        overlay = document.createElement("div");
        overlay.id = "mapOverlay";
        overlay.style.position = "absolute";
        overlay.style.top = "50%";
        overlay.style.left = "50%";
        overlay.style.transform = "translate(-50%, -50%)";
        overlay.style.color = "#888";
        overlay.style.fontSize = "1.2em";
        overlay.style.textAlign = "center";
        overlay.style.pointerEvents = "none";
        overlay.innerHTML =
          "No base map loaded.<br>Upload a GeoTIFF map to begin.<br><br><br><br><br><br><br><br><br><br><br><br><br><br><br>JOE SIBI M";
        mapContainer.appendChild(overlay);
      }

      this.map.on("mousemove", (e) => this.updateCoordinateDisplay(e));

      this.map.on("click", (e) => {
        if (this.isMeasuring) {
          const latlng = e.latlng;

          const marker = L.circleMarker(latlng, {
            radius: 3,
            color: "#000000ff",
            fillColor: "#00ced1ff",
            fillOpacity: 0.8,
            weight: 2,
            pane: "tooltipPane",
          }).addTo(this.map);

          this.measureMarkers.push(marker);
          this.measurePoints.push(latlng);

          if (this.measurePolyline) {
            this.map.removeLayer(this.measurePolyline);
          }

          this.measurePolyline = L.polyline(this.measurePoints, {
            color: "#00CED1",
            weight: 2,
            opacity: 0.9,
            pane: "tooltipPane",
          }).addTo(this.map);

          let totalDistance = 0;
          for (let i = 1; i < this.measurePoints.length; i++) {
            totalDistance += this.map.distance(
              this.measurePoints[i - 1],
              this.measurePoints[i],
            );
          }
          const measurePathDisplay = document.getElementById("measurePath");
          if (measurePathDisplay) {
            measurePathDisplay.textContent = `Total distance: ${(
              totalDistance / 1000
            ).toFixed(2)} km`;
          }
        } else {
          this.onMapClick(e);
        }
      });

      L.control.scale().addTo(this.map);
      this.addNorthPointer();

      const measureButton = document.getElementById("measureButton");
      measureButton.addEventListener("click", () => {
        this.isMeasuring = !this.isMeasuring;

        if (this.isMeasuring) {
          for (const markerObj of this.markers.values()) {
            const markerElement = markerObj.marker.getElement();
            if (markerElement) {
              markerElement.style.pointerEvents = "none";
            }
          }

          this.measureMarkers.forEach((marker) => this.map.removeLayer(marker));
          this.measureMarkers = [];
          if (this.measurePolyline) {
            this.map.removeLayer(this.measurePolyline);
            this.measurePolyline = null;
          }
          this.measurePoints = [];

          const measurePathDisplay = document.getElementById("measurePath");
          if (measurePathDisplay) {
            measurePathDisplay.textContent = "Click on map to add points";
          }
          measureButton.textContent = "Stop";
        } else {
          for (const markerObj of this.markers.values()) {
            const markerElement = markerObj.marker.getElement();
            if (markerElement) {
              markerElement.style.pointerEvents = "auto";
            }
          }

          this.measureMarkers.forEach((marker) => this.map.removeLayer(marker));
          this.measureMarkers = [];
          if (this.measurePolyline) {
            this.map.removeLayer(this.measurePolyline);
            this.measurePolyline = null;
          }
          this.measurePoints = [];

          const measurePathDisplay = document.getElementById("measurePath");
          if (measurePathDisplay) {
            measurePathDisplay.textContent = "Measure Path";
          }
          measureButton.textContent = "Start";
        }
      });

      console.log("Map initialized in offline-only mode");
    } catch (error) {
      console.error("Map initialization failed:", error);
      throw error;
    }
  }

  clearMainMarkers() {
    try {
      if (this.markerLayer) this.markerLayer.clearLayers();
      this.markers.clear();
    } catch (error) {
      console.warn("Error clearing main markers:", error);
    }
  }

  addNorthPointer() {
    if (!this.map) return;

    // Create a custom north pointer control
    const NorthPointer = L.Control.extend({
      options: {
        position: "topleft",
      },

      onAdd: (map) => {
        const container = L.DomUtil.create("div", "north-pointer-control");

        container.innerHTML = `
    <img
      id="northPointer"
      src="north.svg"
      alt="North"
      style="
        width: 50px;
        height: auto;
        cursor: pointer;
        user-select: none;
        transition: transform 0.2s ease;
        display: block;
        margin: 10px;
      "
    />
  `;

        L.DomEvent.disableClickPropagation(container);

        container.addEventListener("click", () => {
          // Reset map to North-up
          map.setBearing?.(0); // if rotation plugin exists
          map.setRotation?.(0); // alternative plugin API

          // Reset pointer rotation
          document.getElementById("northPointer").style.transform =
            "rotate(0deg)";
        });

        return container;
      },
    });

    new NorthPointer().addTo(this.map);
  }

  async loadLegends() {
    try {
      // Load default legends first
      for (const legend of this.defaultLegends) {
        this.legends.set(legend.id, legend);

        // Save to database if not exists
        try {
          const existing = await this.dbGet("legends", legend.id);
          if (!existing) {
            await this.dbPut("legends", legend);
          }
        } catch (error) {
          console.warn("Could not save legend to database:", error);
        }
      }

      // Try to load custom legends from database
      try {
        const customLegends = await this.dbGetAll("legends");
        for (const legend of customLegends) {
          if (!this.legends.has(legend.id)) {
            this.legends.set(legend.id, legend);
          }
        }
      } catch (error) {
        console.warn("Could not load custom legends:", error);
      }

      this.updateLegendSelector();

      console.log("Legends loaded:", this.legends.size);
    } catch (error) {
      console.error("Error loading legends:", error);
    }
  }

  async loadExistingMarkers() {
    try {
      const markers = await this.dbGetAll("markers");
      for (const markerData of markers) {
        this.createMarkerFromData(markerData);
      }
    } catch (error) {
      console.warn("Could not load existing markers:", error);
    }
  }

  updateLegendSelector() {
    try {
      const selector = document.getElementById("legendSelector");
      if (!selector) {
        console.error("Legend selector not found");
        return;
      }

      selector.innerHTML = '<option value="">Select Legend Type</option>';

      for (const [id, legend] of this.legends) {
        const option = document.createElement("option");
        option.value = id;
        option.textContent = `${legend.name} (${legend.symbol})`;
        selector.appendChild(option);
      }

      console.log("Legend selector updated with", this.legends.size, "legends");
      // Keep fullscreen legend UI in sync if present
      try {
        this.populateFullscreenLegendCheckboxes();
      } catch (error) {
        // ignore if control not present or any errors
      }
    } catch (error) {
      console.error("Error updating legend selector:", error);
    }
  }

  setupEventListeners() {
    try {
      // Existing header controls
      const searchBtn = document.getElementById("searchBtn");
      const clearSearchBtn = document.getElementById("clearSearchBtn");
      const currentLocationBtn = document.getElementById("currentLocationBtn");
      if (searchBtn)
        searchBtn.addEventListener("click", () => this.searchCoordinates());
      if (clearSearchBtn)
        clearSearchBtn.addEventListener("click", () => this.clearSearch());
      if (currentLocationBtn)
        currentLocationBtn.addEventListener("click", () =>
          this.getCurrentLocation(),
        );

      // Legend selector
      const legendSelector = document.getElementById("legendSelector");
      if (legendSelector) {
        legendSelector.addEventListener("change", async (e) => {
          this.currentLegend = e.target.value
            ? this.legends.get(e.target.value)
            : null;
          this.updateMapCursor();

          if (!this.map) return;

          // Remove all markers from map
          this.clearMainMarkers();

          if (!this.currentLegend) return;

          try {
            const allMarkers = await this.dbGetAll("markers");
            const filteredMarkers = allMarkers.filter(
              (m) => m.legendId === this.currentLegend.id,
            );

            // CREATE MARKERS - this will auto-add to map and this.markers
            await this.createMarkersInBatches(filteredMarkers);

            // Fit bounds
            const latLngs = filteredMarkers.map((m) => [m.lat, m.lng]);
            if (latLngs.length > 0) {
              this.map.fitBounds(latLngs, { padding: [20, 20], maxZoom: 15 });
            }
          } catch (error) {
            console.error("Error filtering markers on legend change:", error);
            this.showToast(
              "Failed to load markers for selected legend",
              "error",
            );
          }
        });
      }

      // Sidebar buttons
      const createCustomLegendBtn = document.getElementById(
        "createCustomLegendBtn",
      );
      const plotAllLegendsToggle = document.getElementById(
        "plotAllLegendsToggle",
      );
      const viewLegendBtn = document.getElementById("viewLegendBtn");
      const exportDataBtn = document.getElementById("exportDataBtn");
      const downloadJsonBtn = document.getElementById("downloadJsonBtn");
      const clearAllDataBtn = document.getElementById("clearAllDataBtn");
      const importJsonBtn = document.getElementById("importJsonBtn");
      const importJsonFileInput = document.getElementById(
        "importJsonFileInput",
      );

      if (createCustomLegendBtn)
        createCustomLegendBtn.addEventListener("click", () =>
          this.showCustomLegendModal(),
        );
      if (viewLegendBtn)
        viewLegendBtn.addEventListener("click", () => this.showViewDataModal());
      if (plotAllLegendsToggle)
        plotAllLegendsToggle.addEventListener("change", (e) =>
          this.togglePlotAllLegends(e.target.checked),
        );
      if (exportDataBtn)
        exportDataBtn.addEventListener("click", () => this.exportToExcel());
      if (clearAllDataBtn)
        clearAllDataBtn.addEventListener("click", () => this.clearAllData());
      if (downloadJsonBtn)
        downloadJsonBtn.addEventListener("click", () =>
          this.downloadDataAsJson(),
        );
      if (importJsonBtn && importJsonFileInput) {
        importJsonBtn.addEventListener("click", () =>
          importJsonFileInput.click(),
        );
        importJsonFileInput.addEventListener("change", (e) => {
          const file = e.target.files[0];
          if (file) {
            this.importDataFromJsonFile(file);
            importJsonFileInput.value = ""; // reset input
          }
        });
      }

      // Excel import
      const importExcelBtn = document.getElementById("importExcelBtn");
      const importExcelFileInput = document.getElementById(
        "importExcelFileInput",
      );
      if (importExcelBtn && importExcelFileInput) {
        importExcelBtn.addEventListener("click", () =>
          importExcelFileInput.click(),
        );
        importExcelFileInput.addEventListener("change", (e) => {
          const file = e.target.files[0];
          if (file) {
            this.importDataFromExcel(file);
            importExcelFileInput.value = ""; // reset input
          }
        });
      }

      // Legend properties editor
      const editLegendPropertiesBtn = document.getElementById(
        "editLegendPropertiesBtn",
      );
      if (editLegendPropertiesBtn)
        editLegendPropertiesBtn.addEventListener("click", () =>
          this.showEditLegendPropertiesModal(),
        );

      // GeoTIFF upload buttons and drag-drop events
      const selectGeoTiffBtn = document.getElementById("selectGeoTiffBtn");
      const geotiffFileInput = document.getElementById("geotiffFileInput");
      const geotiffUploadArea = document.getElementById("geotiffUploadArea");

      if (selectGeoTiffBtn) {
        selectGeoTiffBtn.addEventListener("click", () => {
          if (geotiffFileInput) geotiffFileInput.click();
        });
      }

      if (geotiffFileInput) {
        geotiffFileInput.addEventListener("change", (e) =>
          this.handleGeoTiffUpload(e),
        );
      }

      if (geotiffUploadArea) {
        geotiffUploadArea.addEventListener("dragover", (e) => {
          e.preventDefault();
          geotiffUploadArea.classList.add("drag-over");
        });
        geotiffUploadArea.addEventListener("dragleave", () => {
          geotiffUploadArea.classList.remove("drag-over");
        });
        geotiffUploadArea.addEventListener("drop", (e) => {
          e.preventDefault();
          geotiffUploadArea.classList.remove("drag-over");
          this.handleGeoTiffUpload(e);
        });
      }

      // Modal controls
      this.setupModalEventListeners();

      // Coordinate search on Enter key press
      const coordinateSearch = document.getElementById("coordinateSearch");
      if (coordinateSearch) {
        coordinateSearch.addEventListener("keypress", (e) => {
          if (e.key === "Enter") {
            this.searchCoordinates();
          }
        });
      }

      const fullscreenBtn = document.getElementById("fullscreenBtn");
      if (fullscreenBtn) {
        fullscreenBtn.addEventListener("click", async () => {
          const elem =
            document.querySelector(".map-container") ||
            document.getElementById("map");
          if (!elem) return;

          const isFull =
            !!document.fullscreenElement ||
            document.webkitFullscreenElement ||
            document.mozFullScreenElement ||
            document.msFullscreenElement;

          if (!isFull) {
            // Enter fullscreen + show legend control
            try {
              if (elem.requestFullscreen) await elem.requestFullscreen();
              else if (elem.webkitRequestFullscreen)
                await elem.webkitRequestFullscreen();
              else if (elem.mozRequestFullScreen)
                await elem.mozRequestFullScreen();
              else if (elem.msRequestFullscreen)
                await elem.msRequestFullscreen();
              else
                console.warn("Fullscreen API not supported on this element.");
            } catch (err) {
              console.warn("requestFullscreen failed", err);
            }
            this.showFullscreenLegendControl();
          } else {
            try {
              if (document.exitFullscreen) await document.exitFullscreen();
              else if (document.webkitExitFullscreen)
                await document.webkitExitFullscreen();
              else if (document.mozCancelFullScreen)
                await document.mozCancelFullScreen();
              else if (document.msExitFullscreen)
                await document.msExitFullscreen();
              else console.warn("Exit fullscreen API not supported.");
            } catch (err) {
              console.warn("exitFullscreen failed", err);
            }

            this.clearFullscreenLegendSelections();
          }

          setTimeout(() => {
            if (this.map && typeof this.map.invalidateSize === "function") {
              this.map.invalidateSize();
            }
          }, 200);
        });
      }

      // Handle fullscreen changes triggered outside the fullscreen button (ESC, F11, browser UI)
      const handleFullscreenChange = () => {
        const isFull =
          !!document.fullscreenElement ||
          document.webkitFullscreenElement ||
          document.mozFullScreenElement ||
          document.msFullscreenElement;

        if (!isFull) {
          try {
            // Clear any fullscreen-selected legends and hide the control
            this.clearFullscreenLegendSelections();
            this.hideFullscreenLegendControl();
          } catch (err) {
            console.warn("Error handling fullscreen change:", err);
          }
        }
      };

      // Add vendor-prefixed fullscreen change events for broad browser support
      document.addEventListener("fullscreenchange", handleFullscreenChange);
      document.addEventListener(
        "webkitfullscreenchange",
        handleFullscreenChange,
      );
      document.addEventListener("mozfullscreenchange", handleFullscreenChange);
      document.addEventListener("MSFullscreenChange", handleFullscreenChange);

      const callButton = document.getElementById("callButton");
      const phoneNumberInput = document.getElementById("phoneNumberInput");

      if (callButton && phoneNumberInput) {
        callButton.addEventListener("click", (e) => {
          e.preventDefault();
          const phoneNumber = phoneNumberInput.value.trim();
          if (phoneNumber) {
            window.location.href = `tel:${phoneNumber}`;
          } else {
            this.showToast("Please enter a phone number first.", "warning");
          }
        });
      }

      document.addEventListener("click", (e) => {
        const btn = e.target.closest("button");
        if (!btn) return;

        // Delete marker from popup or other places
        if (btn.classList.contains("marker-delete-btn")) {
          const markerId = btn.dataset.markerId;
          if (markerId) this.deleteMarker(markerId);
          return;
        }

        // View marker on map (table action)
        if (btn.classList.contains("view-marker-btn")) {
          const lat = parseFloat(btn.dataset.lat);
          const lng = parseFloat(btn.dataset.lng);
          if (!isNaN(lat) && !isNaN(lng)) this.viewMarkerOnMap(lat, lng);
          return;
        }

        // Delete marker from data table
        if (btn.classList.contains("delete-marker-table-btn")) {
          const markerId = btn.dataset.markerId;
          const row = btn.closest("tr");
          if (markerId) this.deleteMarkerFromTable(markerId, row);
          return;
        }

        // Remove a custom field in the legend modal
        if (btn.classList.contains("remove-field-btn")) {
          const fieldId = btn.dataset.fieldId;
          if (fieldId) this.removeCustomField(fieldId);
          return;
        }

        // Save a new marker row created directly in the table
        if (btn.classList.contains("save-new-marker-btn")) {
          this.saveNewMarkerFromTable(btn);
          return;
        }
      });

      console.log("Event listeners set up successfully");
    } catch (error) {
      console.error("Error setting up event listeners:", error);
    }
  }

  setupModalEventListeners() {
    try {
      const closeCustomLegendModal = document.getElementById(
        "closeCustomLegendModal",
      );
      const cancelCustomLegend = document.getElementById("cancelCustomLegend");
      const customLegendForm = document.getElementById("customLegendForm");
      const addCustomField = document.getElementById("addCustomField");
      const deleteLegendBtn = document.getElementById("deleteLegendBtn");

      if (closeCustomLegendModal)
        closeCustomLegendModal.addEventListener("click", () =>
          this.hideModal("customLegendModal"),
        );
      if (cancelCustomLegend)
        cancelCustomLegend.addEventListener("click", () =>
          this.hideModal("customLegendModal"),
        );
      if (customLegendForm)
        customLegendForm.addEventListener("submit", (e) =>
          this.handleCustomLegendSubmit(e),
        );
      if (addCustomField)
        addCustomField.addEventListener("click", () => this.addCustomField());
      if (deleteLegendBtn) {
        deleteLegendBtn.addEventListener("click", () => {
          // Require a selected legend
          if (!this.currentLegend) {
            this.showToast("Please select a legend to delete.", "warning");
            return;
          }

          // Proceed to delete regardless of whether legend is custom or default
          this.deleteLegendAndRelatedData(this.currentLegend.id);
        });
      }

      const closeDataEntryModal = document.getElementById(
        "closeDataEntryModal",
      );
      const cancelDataEntry = document.getElementById("cancelDataEntry");
      const dataEntryForm = document.getElementById("dataEntryForm");

      if (closeDataEntryModal)
        closeDataEntryModal.addEventListener("click", () =>
          this.hideModal("dataEntryModal"),
        );
      if (cancelDataEntry)
        cancelDataEntry.addEventListener("click", () =>
          this.hideModal("dataEntryModal"),
        );
      if (dataEntryForm)
        dataEntryForm.addEventListener("submit", (e) =>
          this.handleDataEntrySubmit(e),
        );

      const closeEditLegendPropertiesModal = document.getElementById(
        "closeEditLegendPropertiesModal",
      );
      const cancelEditLegendProperties = document.getElementById(
        "cancelEditLegendProperties",
      );
      const editLegendPropertiesForm = document.getElementById(
        "editLegendPropertiesForm",
      );
      const editLegendSelector = document.getElementById("editLegendSelector");

      if (closeEditLegendPropertiesModal)
        closeEditLegendPropertiesModal.addEventListener("click", () =>
          this.hideModal("editLegendPropertiesModal"),
        );
      if (cancelEditLegendProperties)
        cancelEditLegendProperties.addEventListener("click", () =>
          this.hideModal("editLegendPropertiesModal"),
        );
      if (editLegendPropertiesForm)
        editLegendPropertiesForm.addEventListener("submit", (e) =>
          this.handleEditLegendPropertiesSubmit(e),
        );
      if (editLegendSelector)
        editLegendSelector.addEventListener("change", (e) => {});

      if (cancelEditLegendProperties) {
        cancelEditLegendProperties.addEventListener("click", () => {
          const selectedLegendId =
            document.getElementById("editLegendSelector")?.value;
          if (selectedLegendId) {
            this.hideModal("editLegendPropertiesModal");
            this.openCustomLegendEditor(selectedLegendId);
          } else {
            this.showToast("Please select a legend to edit", "warning");
          }
        });
      }

      const closeViewDataModal = document.getElementById("closeViewDataModal");
      if (closeViewDataModal)
        closeViewDataModal.addEventListener("click", () =>
          this.hideModal("viewDataModal"),
        );

      const addNewEntryBtn = document.getElementById("addNewEntryBtn");
      if (addNewEntryBtn)
        addNewEntryBtn.addEventListener("click", () =>
          this.addNewRowToDataTable(),
        );

      const saveLegendDataBtn = document.getElementById("saveLegendDataBtn");
      if (saveLegendDataBtn)
        saveLegendDataBtn.addEventListener("click", async () => {
          await this.saveAllLegendDataChanges();
        });

      const tableBody = document.getElementById("dataTableBody");
      if (tableBody) {
        tableBody.addEventListener("change", (event) => {
          const target = event.target;
          if (target.classList.contains("table-input")) {
            const row = target.closest("tr");
            if (!row) return;
            const markerId = row.dataset.markerId;
            const fieldName = target.dataset.field;
            if (!markerId || !fieldName) return;
            app.updateMarkerFromTable(markerId, fieldName, target.value);
          }
        });
      }

      console.log("Modal event listeners set up successfully");
    } catch (error) {
      console.error("Error setting up modal event listeners:", error);
    }
  }

  // ADD THESE COMPLETE METHODS

  showFullscreenLegendControl() {
    const control = document.getElementById("fullscreenLegendControl");
    if (control) {
      control.classList.remove("hidden");

      const plotAllToggle = document.getElementById("plotAllLegendsToggle");
      if (plotAllToggle && plotAllToggle.checked) {
        plotAllToggle.checked = false;
        this.togglePlotAllLegends(false);
      }

      for (const [id, layerGroup] of this.legendLayers) {
        if (this.map.hasLayer(layerGroup)) {
          this.map.removeLayer(layerGroup);
        }
        layerGroup.clearLayers();
      }

      const legendSelector = document.getElementById("legendSelector");
      if (legendSelector) {
        legendSelector.value = "";
        legendSelector.dispatchEvent(new Event("change", { bubbles: true }));
      }

      this.populateFullscreenLegendCheckboxes();
      this.setupFullscreenCoordSearch();
      try {
        if (typeof L !== "undefined" && L.Draggable) {
          if (this.fullscreenLegendDraggable) {
            this.fullscreenLegendDraggable.disable();
            this.fullscreenLegendDraggable = null;
          }
          const header = control.querySelector(".legend-header");
          this.fullscreenLegendDraggable = new L.Draggable(control, header);
          this.fullscreenLegendDraggable.enable();
        }
      } catch (error) {
        console.warn(
          "Could not enable draggable fullscreen legend control:",
          error,
        );
      }
    }
  }

  hideFullscreenLegendControl() {
    const control = document.getElementById("fullscreenLegendControl");
    if (control) {
      control.classList.add("hidden");
      try {
        if (this.fullscreenLegendDraggable) {
          this.fullscreenLegendDraggable.disable();
          this.fullscreenLegendDraggable = null;
        }
      } catch (error) {
        console.warn(
          "Could not disable draggable fullscreen legend control:",
          error,
        );
      }
    }
  }

  clearFullscreenLegendSelections() {
    this.hideFullscreenLegendControl();

    const checkboxes = document.querySelectorAll(
      "#legendCheckboxes input[type='checkbox']",
    );
    checkboxes.forEach((checkbox) => {
      checkbox.checked = false;
    });

    for (const [id, markerObj] of this.markers) {
      if (markerObj.marker && this.map.hasLayer(markerObj.marker)) {
        this.map.removeLayer(markerObj.marker);
      }
    }
    this.markers.clear();

    for (const [id, layerGroup] of this.legendLayers) {
      if (this.map.hasLayer(layerGroup)) {
        this.map.removeLayer(layerGroup);
      }
      layerGroup.clearLayers();
    }
  }

  populateFullscreenLegendCheckboxes() {
    const container = document.getElementById("legendCheckboxes");
    if (!container) return;

    container.innerHTML = "";

    for (const [id, legend] of this.legends) {
      // Create/lookup a dedicated layer group for fullscreen display; do not auto-add to the map
      const layerGroup = this.legendLayers.get(id) || L.layerGroup();
      this.legendLayers.set(id, layerGroup);

      const div = document.createElement("div");
      div.className = "legend-item";
      div.innerHTML = `
      <input type="checkbox" id="legend-${id}" data-legend-id="${id}">
      <div class="legend-color" style="background-color: ${legend.color}"></div>
      <label for="legend-${id}">${legend.name} ${legend.symbol}</label>
    `;

      const checkbox = div.querySelector("input");
      checkbox.addEventListener("change", (e) => {
        this.toggleLegendVisibility(id, e.target.checked);
      });
      // Prevent map interactions while clicking/dragging within the control
      div.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
      });

      container.appendChild(div);
    }

    // Close button handler
    const closeBtn = document.getElementById("closeLegendControl");
    if (closeBtn) {
      closeBtn.onclick = () => {
        this.hideFullscreenLegendControl();
      };
    }
  }

  isLegendVisible(legendId) {
    // Legend considered visible if either its layerGroup is on the map
    // or any of the main markers belonging to it are present on the map
    try {
      const layerGroup = this.legendLayers.get(legendId);
      if (layerGroup && this.map && this.map.hasLayer(layerGroup)) return true;

      // Check main markers
      for (const [id, markerObj] of this.markers) {
        try {
          if (
            markerObj &&
            markerObj.data &&
            markerObj.data.legendId === legendId &&
            markerObj.marker &&
            this.map.hasLayer(markerObj.marker)
          ) {
            return true;
          }
        } catch (err) {
          // ignore per-marker errors
        }
      }
      return false;
    } catch (error) {
      return false;
    }
  }

  toggleLegendVisibility(legendId, visible) {
    const layerGroup = this.legendLayers.get(legendId);
    if (!layerGroup) return;

    if (visible) {
      this.map.addLayer(layerGroup);
    } else {
      this.map.removeLayer(layerGroup);
    }

    if (visible && layerGroup.getLayers().length === 0) {
      this.loadMarkersForLegendInLayer(legendId, layerGroup);
    }
  }

  async loadMarkersForLegendInLayer(legendId, layerGroup) {
    try {
      const markers = await this.dbGetAll("markers");
      const legendMarkers = markers.filter((m) => m.legendId === legendId);

      for (const markerData of legendMarkers) {
        const legend = this.legends.get(legendId);
        if (legend) {
          // CREATE NEW MARKER INSTANCE for fullscreen layer (don't reuse main map marker)
          const fullscreenMarker = this.createFullscreenMarker(
            markerData,
            legend,
          );
          if (fullscreenMarker) {
            fullscreenMarker.addTo(layerGroup); // Add to layer group only
          }
        }
      }
    } catch (error) {
      console.warn("Error loading markers for fullscreen legend:", error);
    }
  }

  createFullscreenMarker(markerData, legend) {
    try {
      // Create marker WITHOUT adding to main map or tracking in this.markers
      const marker = L.marker([markerData.lat, markerData.lng], {
        icon: L.divIcon({
          className: "custom-marker fullscreen-marker",
          html: `<div style="background-color: ${legend.color}; color: white; border: 2px solid white; border-radius: 50%; width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; font-weight: bold; font-size: 16px; box-shadow: 0 2px 4px rgba(0,0,0,0.3);">${legend.symbol}</div>`,
          iconSize: [32, 32],
          iconAnchor: [16, 32],
        }),
      });

      // Simplified popup (no delete button for fullscreen layers)
      let popupContent = `<div style="min-width: 200px;">
      <h4>${legend.name}</h4>`;

      if (markerData.data) {
        for (const [key, value] of Object.entries(markerData.data)) {
          const field = legend.fields.find((f) => f.name === key);
          const label = field ? field.label : key;
          popupContent += `<p><strong>${label}:</strong> ${value || "N/A"}</p>`;
        }
      }

      popupContent += `</div>`;
      marker.bindPopup(popupContent);

      return marker;
    } catch (error) {
      console.error("Error creating fullscreen marker:", error);
      return null;
    }
  }

  setupFullscreenCoordSearch() {
    const searchInput = document.getElementById("fullscreenCoordSearch");
    const searchBtn = document.getElementById("fullscreenSearchBtn");
    const clearBtn = document.getElementById("fullscreenClearSearchBtn");

    if (searchBtn) {
      searchBtn.addEventListener("click", () =>
        this.fullscreenSearchCoordinates(),
      );
    }

    if (clearBtn) {
      clearBtn.addEventListener("click", () => this.fullscreenClearSearch());
    }

    if (searchInput) {
      searchInput.addEventListener("keypress", (e) => {
        if (e.key === "Enter") this.fullscreenSearchCoordinates();
      });

      // Show cursor coordinates until user types
      let isUserTyping = false;

      searchInput.addEventListener("input", () => {
        isUserTyping = searchInput.value.trim().length > 0;
      });

      searchInput.addEventListener("focus", () => {
        isUserTyping = searchInput.value.trim().length > 0;
      });

      // Store reference to isUserTyping so fullscreenSearchCoordinates can reset it
      this.fullscreenCoordInputTyping = { isTyping: false };

      // Track mouse movement to show coordinates
      if (this.map) {
        this.map.on("mousemove", (e) => {
          if (
            !this.fullscreenCoordInputTyping.isTyping &&
            document
              .getElementById("fullscreenLegendControl")
              ?.classList.contains("hidden") === false
          ) {
            const lat = e.latlng.lat.toFixed(4);
            const lng = e.latlng.lng.toFixed(4);
            searchInput.placeholder = `${lat}, ${lng}`;
          }
        });
      }
    }
  }

  fullscreenSearchCoordinates() {
    const input = document.getElementById("fullscreenCoordSearch");
    if (!input) return;

    const inputValue = input.value.trim();
    if (!inputValue) return;

    const coords = inputValue.split(",").map((c) => parseFloat(c.trim()));
    if (coords.length !== 2 || coords.some(isNaN)) {
      this.showToast("Invalid coordinates format. Use lat, lng", "error");
      return;
    }

    const [lat, lng] = coords;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      this.showToast("Invalid coordinate values", "error");
      return;
    }

    this.map.setView([lat, lng], 11);

    if (this.fullscreenSearchMarker) {
      this.map.removeLayer(this.fullscreenSearchMarker);
    }
    this.fullscreenSearchMarker = L.marker([lat, lng], {
      icon: L.icon({
        iconUrl: "loc.svg",
        iconSize: [40, 40], // match your SVG viewBox
        iconAnchor: [20, 40], // bottom center = tip of pin
        popupAnchor: [0, -40], // optional
        className: "search-marker-icon",
      }),
    }).addTo(this.map);

    this.addActivityLog(
      `Fullscreen search: ${lat.toFixed(4)}, ${lng.toFixed(4)}`,
    );

    // Clear input and reset typing flag so cursor coordinates show again
    input.value = "";
    if (this.fullscreenCoordInputTyping) {
      this.fullscreenCoordInputTyping.isTyping = false;
    }
  }

  fullscreenClearSearch() {
    const input = document.getElementById("fullscreenCoordSearch");
    if (input) {
      input.value = "";
      // Reset typing flag so cursor coordinates show again
      if (this.fullscreenCoordInputTyping) {
        this.fullscreenCoordInputTyping.isTyping = false;
      }
    }

    if (this.fullscreenSearchMarker) {
      this.map.removeLayer(this.fullscreenSearchMarker);
      this.fullscreenSearchMarker = null;
    }
  }

  onMapClick(e) {
    if (!this.currentLegend) {
      this.showToast("Please select a legend type first", "warning");
      return;
    }

    this.showDataEntryModal(e.latlng);
  }

  updateCoordinateDisplay(e) {
    try {
      this._pendingCoords = e.latlng;
      if (this._coordRafId) return;

      this._coordRafId = requestAnimationFrame(() => {
        const coordsElement = document.getElementById("currentCoords");
        if (coordsElement && this._pendingCoords) {
          const coords = this._pendingCoords;
          coordsElement.textContent = `${coords.lat.toFixed(
            6,
          )}, ${coords.lng.toFixed(6)}`;
        }
        this._coordRafId = 0;
      });
    } catch (error) {
      console.warn("Error updating coordinate display:", error);
    }
  }

  updateMapCursor() {
    try {
      const mapContainer = document.getElementById("map");
      if (mapContainer) {
        if (this.currentLegend) {
          mapContainer.style.cursor = "crosshair";
        } else {
          mapContainer.style.cursor = "";
        }
      }
    } catch (error) {
      console.warn("Error updating map cursor:", error);
    }
  }

  searchCoordinates() {
    try {
      const input = document.getElementById("coordinateSearch");
      if (!input) return;

      const inputValue = input.value.trim();
      if (!inputValue) return;

      const coords = inputValue.split(",").map((c) => parseFloat(c.trim()));
      if (coords.length !== 2 || coords.some(isNaN)) {
        this.showToast("Invalid coordinates format. Use: lat, lng", "error");
        return;
      }

      const [lat, lng] = coords;
      if (Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        this.showToast("Invalid coordinate values", "error");
        return;
      }

      this.map.setView([lat, lng], 11); //

      // Remove existing marker
      if (this.searchMarker) {
        this.map.removeLayer(this.searchMarker);
      }

      // Add new marker
      this.searchMarker = L.marker([lat, lng], {
        icon: L.icon({
          iconUrl: "loc.svg",
          iconSize: [40, 40],
          iconAnchor: [20, 40],
          popupAnchor: [0, -40],
          className: "search-marker-icon",
        }),
      }).addTo(this.map);

      this.addActivityLog(
        `Searched coordinates: ${lat.toFixed(4)}, ${lng.toFixed(4)}`,
      );
    } catch (error) {
      console.error("Search error:", error);
      this.showToast("Search failed", "error");
    }
  }

  clearSearch() {
    try {
      const input = document.getElementById("coordinateSearch");
      if (input) input.value = "";

      if (this.searchMarker) {
        this.map.removeLayer(this.searchMarker);
        this.searchMarker = null;
      }
    } catch (error) {
      console.warn("Error clearing search:", error);
    }
  }

  getCurrentLocation() {
    if (!navigator.geolocation) {
      this.showToast("Geolocation not supported", "error");
      return;
    }

    this.showLoading("Getting your location...");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        this.hideLoading();
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        this.map.setView([lat, lng], 11);

        // Add location marker
        if (this.locationMarker) {
          this.map.removeLayer(this.locationMarker);
        }

        this.locationMarker = L.marker([lat, lng], {
          icon: L.divIcon({
            className: "location-marker",
            html: '<div style="background: #00ff00; color: black; border-radius: 50%; width: 16px; height: 16px; display: flex; align-items: center; justify-content: center; font-size: 10px;">●</div>',
            iconSize: [16, 16],
          }),
        }).addTo(this.map);

        this.addActivityLog(`Located at: ${lat.toFixed(4)}, ${lng.toFixed(4)}`);
      },
      (error) => {
        this.hideLoading();
        this.showToast("Could not get location: " + error.message, "error");
      },
    );
  }

  showCustomLegendModal() {
    try {
      const modal = document.getElementById("customLegendModal");
      if (!modal) {
        console.error("Custom legend modal not found");
        return;
      }

      // Reset form
      const legendName = document.getElementById("legendName");
      const legendSymbol = document.getElementById("legendSymbol");
      const legendColor = document.getElementById("legendColor");
      const customFields = document.getElementById("customFields");

      if (legendName) legendName.value = "";
      if (legendSymbol) legendSymbol.value = "";
      if (legendColor) legendColor.value = "#2E8B57";
      if (customFields) customFields.innerHTML = "";

      // Clear editing state so form behaves as "create" by default
      this.editingLegendId = null;
      this.currentLegend = null;

      this.customFieldCounter = 0;
      this.addCustomField(); // Add at least one field
      // Ensure modal title reflects creation
      const header = document.querySelector(
        "#customLegendModal .modal-header h2",
      );
      if (header) header.textContent = "Create Custom Legend";

      // Reset submit button text to "Create Legend"
      const submitBtn = document.querySelector(
        "#customLegendForm button[type='submit']",
      );
      if (submitBtn) submitBtn.textContent = "Create Legend";

      this.showModal("customLegendModal");
    } catch (error) {
      console.error("Error showing custom legend modal:", error);
      this.showToast("Failed to open custom legend creator", "error");
    }
  }

  /**
   * Open the custom legend modal prefilled for editing an existing legend
   * so the same UI (including Add Field) can be reused.
   */
  openCustomLegendEditor(legendId) {
    try {
      if (!legendId) return;
      const legend = this.legends.get(legendId);
      if (!legend) {
        this.showToast("Legend not found", "error");
        return;
      }

      this.editingLegendId = legendId;
      this.currentLegend = legend;

      // Populate the create/edit modal fields
      const legendName = document.getElementById("legendName");
      const legendSymbol = document.getElementById("legendSymbol");
      const legendColor = document.getElementById("legendColor");
      const customFields = document.getElementById("customFields");

      if (legendName) legendName.value = legend.name || "";
      if (legendSymbol) legendSymbol.value = legend.symbol || "";
      if (legendColor) legendColor.value = legend.color || "#2E8B57";

      // Populate fields
      if (customFields) {
        customFields.innerHTML = "";
        this.customFieldCounter = 0;
        for (const field of legend.fields || []) {
          const fieldId = ++this.customFieldCounter;
          const fieldDiv = document.createElement("div");
          fieldDiv.className = "custom-field";
          fieldDiv.dataset.fieldId = fieldId;

          const optionsValue = (field.options || []).join(", ");

          fieldDiv.innerHTML = `
                <div class="custom-field-header">
                  <span class="custom-field-title">Field ${fieldId}</span>
                  <button type="button" class="remove-field-btn" data-field-id="${fieldId}">×</button>
                </div>
                <div class="custom-field-grid">
                    <div class="form-group">
                        <label class="form-label">Field Name</label>
                        <input type="text" class="form-control field-name" required value="${
                          field.label
                        }" />
                    </div>
                    <div class="form-group">
                        <label class="form-label">Data Type</label>
                        <select class="form-control field-type">
                            <option value="text" ${
                              field.type === "text" ? "selected" : ""
                            }>Text</option>
                            <option value="number" ${
                              field.type === "number" ? "selected" : ""
                            }>Number</option>
                            <option value="select" ${
                              field.type === "select" ? "selected" : ""
                            }>Dropdown</option>
                            <option value="textarea" ${
                              field.type === "textarea" ? "selected" : ""
                            }>Textarea</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label class="form-label">Required</label>
                        <input type="checkbox" class="field-required" style="width: auto;" ${
                          field.required ? "checked" : ""
                        } />
                    </div>
                </div>
                <div class="form-group field-options" style="display: ${
                  field.type === "select" ? "block" : "none"
                };">
                    <label class="form-label">Options (comma-separated)</label>
                    <input type="text" class="form-control field-options-input" placeholder="Option1, Option2" value="${optionsValue}" />
                </div>
            `;

          // Bind change handler to show/hide options
          customFields.appendChild(fieldDiv);
          const typeSelect = fieldDiv.querySelector(".field-type");
          const optionsDiv = fieldDiv.querySelector(".field-options");
          if (typeSelect && optionsDiv) {
            typeSelect.addEventListener("change", (e) => {
              optionsDiv.style.display =
                e.target.value === "select" ? "block" : "none";
            });
          }
        }
      }

      // Change modal title to indicate editing
      const header = document.querySelector(
        "#customLegendModal .modal-header h2",
      );
      if (header) header.textContent = "Edit Legend";

      // Change submit button text to "Update Legend"
      const submitBtn = document.querySelector(
        "#customLegendForm button[type='submit']",
      );
      if (submitBtn) submitBtn.textContent = "Update Legend";

      this.showModal("customLegendModal");
    } catch (error) {
      console.error("Error opening custom legend editor:", error);
      this.showToast("Could not open editor", "error");
    }
  }

  addCustomField() {
    try {
      const container = document.getElementById("customFields");
      if (!container) {
        console.error("Custom fields container not found");
        return;
      }

      const fieldId = ++this.customFieldCounter;

      const fieldDiv = document.createElement("div");
      fieldDiv.className = "custom-field";
      fieldDiv.dataset.fieldId = fieldId;

      fieldDiv.innerHTML = `
                <div class="custom-field-header">
              <span class="custom-field-title">Field ${fieldId}</span>
              <button type="button" class="remove-field-btn" data-field-id="${fieldId}">×</button>
                </div>
                <div class="custom-field-grid">
                    <div class="form-group">
                        <label class="form-label">Field Name</label>
                        <input type="text" class="form-control field-name" required>
                    </div>
                    <div class="form-group">
                        <label class="form-label">Data Type</label>
                        <select class="form-control field-type">
                            <option value="text">Text</option>
                            <option value="number">Number</option>
                            <option value="select">Dropdown</option>
                            <option value="textarea">Textarea</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label class="form-label">Required</label>
                        <input type="checkbox" class="field-required" style="width: auto;">
                    </div>
                </div>
                <div class="form-group field-options" style="display: none;">
                    <label class="form-label">Options (comma-separated)</label>
                    <input type="text" class="form-control field-options-input" placeholder="Option1, Option2, Option3">
                </div>
            `;

      container.appendChild(fieldDiv);

      // Show/hide options field based on type
      const typeSelect = fieldDiv.querySelector(".field-type");
      const optionsDiv = fieldDiv.querySelector(".field-options");

      if (typeSelect && optionsDiv) {
        typeSelect.addEventListener("change", (e) => {
          optionsDiv.style.display =
            e.target.value === "select" ? "block" : "none";
        });
      }
    } catch (error) {
      console.error("Error adding custom field:", error);
    }
  }

  removeCustomField(fieldId) {
    try {
      const fieldDiv = document.querySelector(`[data-field-id="${fieldId}"]`);
      if (fieldDiv) {
        fieldDiv.remove();
      }
    } catch (error) {
      console.error("Error removing custom field:", error);
    }
  }

  async importDataFromJsonFile(file) {
    try {
      if (!file) {
        this.showToast("No file selected for import", "warning");
        return;
      }

      this.showLoading("Importing data...");

      const text = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target.result);
        reader.onerror = reject;
        reader.readAsText(file);
      });

      let importData;
      try {
        importData = JSON.parse(text);
      } catch (err) {
        this.showToast("Failed to parse JSON. Invalid file.", "error");
        this.hideLoading();
        return;
      }

      if (!importData.legends || !importData.markers) {
        this.showToast("Invalid data format in JSON", "error");
        this.hideLoading();
        return;
      }

      // Defensive: check these are truly arrays
      if (
        !Array.isArray(importData.legends) ||
        !Array.isArray(importData.markers)
      ) {
        this.showToast("Invalid legends/markers array", "error");
        this.hideLoading();
        return;
      }

      // Clear existing data stores
      await this.dbClear("legends");
      await this.dbClear("markers");

      // Defensive: check in-memory maps exist and are Map objects
      if (this.legends && this.legends.clear) this.legends.clear();
      if (this.markers && this.markers.forEach && this.markers.clear) {
        this.markers.forEach((markerObj) => {
          if (markerObj.marker && this.map)
            this.map.removeLayer(markerObj.marker);
        });
        this.markers.clear();
      }

      // Insert legends
      for (const legend of importData.legends) {
        await this.dbPut("legends", legend);
        this.legends.set(legend.id, legend);
      }

      // Insert markers and add to map
      for (const marker of importData.markers) {
        // Defensive: does legend exist for this marker?
        if (!this.legends.has(marker.legendId)) {
          console.warn(
            `Marker for missing legendId ${marker.legendId} skipped`,
          );
          continue;
        }
        const id = await this.db
          .add("markers", marker)
          .catch(() => marker.id || Date.now() + Math.random());
        marker.id = id;
        this.createMarkerFromData(marker);
      }

      this.updateLegendSelector();

      this.hideLoading();
      this.showToast("Data imported successfully", "success");
      this.addActivityLog("Imported data from JSON file");
    } catch (error) {
      console.error("Error importing JSON file:", error);
      this.showToast("Failed to import data from JSON", "error");
      this.hideLoading();
    }
  }

  async downloadDataAsJson() {
    try {
      // Fetch all legends and markers from your database
      const legends = await this.dbGetAll("legends");
      const markers = await this.dbGetAll("markers");

      // Prepare the export object
      const exportData = {
        legends,
        markers,
      };

      // Convert to JSON string
      const jsonString = JSON.stringify(exportData, null, 2);

      // Download as a file
      const blob = new Blob([jsonString], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `mapping_export_${new Date()
        .toISOString()
        .slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      this.showToast("Data exported as JSON file", "success");
      this.addActivityLog("Exported all legends and markers as JSON");
    } catch (error) {
      console.error("Error exporting data as JSON:", error);
      this.showToast("Failed to export data as JSON", "error");
    }
  }

  async showViewAllDataOnMap() {
    try {
      const markers = await this.dbGetAll("markers");

      // Remove all markers from map
      this.clearMainMarkers();

      // Add all markers, using your standard marker creation logic
      await this.createMarkersInBatches(markers);

      // Adjust map view to fit all markers, if any
      const latLngs = markers.map((m) => [m.lat, m.lng]);
      if (latLngs.length > 0) {
        this.map.fitBounds(latLngs, { padding: [20, 20], maxZoom: 15 });
      }
    } catch (error) {
      console.error("Error showing all markers on map:", error);
      this.showToast("Failed to load all markers on map", "error");
    }
  }

  togglePlotAllLegends(enabled) {
    this.plotAllLegendsActive = enabled;
    const legendSelector = document.getElementById("legendSelector");

    if (enabled) {
      this.showAllLegendsOnMap();
      if (legendSelector) {
        legendSelector.value = "";
        legendSelector.disabled = true;
      }
      this.showToast("Showing all legends", "success");
    } else {
      if (legendSelector) {
        legendSelector.disabled = false;
      }
      this.clearAllLegendsFromMap();
      this.showToast("Indl legend selection enabled", "info");
    }
  }

  async showAllLegendsOnMap() {
    try {
      const markers = await this.dbGetAll("markers");

      this.clearMainMarkers();
      await this.createMarkersInBatches(markers);

      const latLngs = markers.map((m) => [m.lat, m.lng]);
      if (latLngs.length > 0) {
        this.map.fitBounds(latLngs, { padding: [20, 20], maxZoom: 15 });
      }
    } catch (error) {
      console.error("Error showing all legends on map:", error);
      this.showToast("Failed to load all legends", "error");
    }
  }

  clearAllLegendsFromMap() {
    for (const [id, markerObj] of this.markers) {
      this.map.removeLayer(markerObj.marker);
    }
    this.markers.clear();
  }

  async deleteLegendAndRelatedData(legendId) {
    try {
      // Confirm with the user first
      if (
        !confirm(
          "Are you sure you want to delete this legend and ALL associated data? This cannot be undone.",
        )
      ) {
        return;
      }

      // Remove legend from DB
      await this.dbDelete("legends", legendId);

      // Remove legend from in-memory map
      this.legends.delete(legendId);

      // Remove all markers related to the legend from DB
      const allMarkers = await this.dbGetAll("markers");
      const toDelete = allMarkers.filter((m) => m.legendId === legendId);
      for (const marker of toDelete) {
        await this.dbDelete("markers", marker.id);
      }

      // Remove markers from map if present
      for (const [id, markerObj] of this.markers) {
        if (markerObj.data.legendId === legendId) {
          this.map.removeLayer(markerObj.marker);
          this.markers.delete(id);
        }
      }

      this.updateLegendSelector();

      this.showToast(
        "Legend and all associated markers have been deleted.",
        "success",
      );
      this.addActivityLog("Deleted legend and related markers");

      // Optionally close the modal or clear current legend
      this.currentLegend = null;
      this.hideModal("customLegendModal");
    } catch (error) {
      console.error("Error deleting legend and data:", error);
      this.showToast("Failed to delete legend and related data", "error");
    }
  }

  async handleCustomLegendSubmit(e) {
    e.preventDefault();

    try {
      const name = document.getElementById("legendName")?.value.trim();
      const symbol = document.getElementById("legendSymbol")?.value.trim();
      const color = document.getElementById("legendColor")?.value;

      if (!name || !symbol) {
        this.showToast("Name and symbol are required", "error");
        return;
      }

      // Collect custom fields
      const fields = [];
      const fieldDivs = document.querySelectorAll(".custom-field");

      for (const fieldDiv of fieldDivs) {
        const fieldName = fieldDiv.querySelector(".field-name")?.value.trim();
        const fieldType = fieldDiv.querySelector(".field-type")?.value;
        const fieldRequired =
          fieldDiv.querySelector(".field-required")?.checked;
        const fieldOptions = fieldDiv
          .querySelector(".field-options-input")
          ?.value.trim();

        if (!fieldName) {
          this.showToast("All field names are required", "error");
          return;
        }

        const field = {
          name: fieldName.toLowerCase().replace(/\s+/g, "_"),
          label: fieldName,
          type: fieldType,
          required: fieldRequired,
        };

        if (fieldType === "select" && fieldOptions) {
          field.options = fieldOptions
            .split(",")
            .map((opt) => opt.trim())
            .filter((opt) => opt);
        }

        fields.push(field);
      }
      // If editing an existing legend, update it; otherwise create a new one
      if (this.editingLegendId) {
        const existing = this.legends.get(this.editingLegendId) || {};
        existing.name = name;
        existing.symbol = symbol;
        existing.color = color;
        existing.fields = fields;
        existing.custom = true;

        try {
          await this.dbPut("legends", existing);
        } catch (error) {
          console.warn("Could not update legend in database:", error);
        }

        this.legends.set(existing.id, existing);

        // Update existing markers' icons and popups for this legend
        for (const [id, markerObj] of this.markers) {
          try {
            if (markerObj.data && markerObj.data.legendId === existing.id) {
              // update icon
              const newIcon = L.divIcon({
                className: "custom-marker",
                html: `<div style="background-color: ${existing.color}; color: white; border: 2px solid white; border-radius: 50%; width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; font-weight: bold; font-size: 16px; box-shadow: 0 2px 4px rgba(0,0,0,0.3);">${existing.symbol}</div>`,
                iconSize: [32, 32],
                iconAnchor: [16, 32],
              });
              if (markerObj.marker && markerObj.marker.setIcon)
                markerObj.marker.setIcon(newIcon);

              // update popup
              if (markerObj.marker && markerObj.data) {
                const popup = this._buildPopupContent(existing, markerObj.data);
                markerObj.marker.setPopupContent(popup);
              }
            }
          } catch (err) {
            console.warn(
              "Failed updating marker icon/popup after legend edit",
              err,
            );
          }
        }

        this.updateLegendSelector();
        // Also update fullscreen legend UI and markers if open
        try {
          this.populateFullscreenLegendCheckboxes();
          const fgLayerGroup = this.legendLayers.get(existing.id);
          if (fgLayerGroup) {
            const newIcon = L.divIcon({
              className: "custom-marker",
              html: `<div style="background-color: ${existing.color}; color: white; border: 2px solid white; border-radius: 50%; width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; font-weight: bold; font-size: 16px; box-shadow: 0 2px 4px rgba(0,0,0,0.3);">${existing.symbol}</div>`,
              iconSize: [32, 32],
              iconAnchor: [16, 32],
            });
            fgLayerGroup.eachLayer((layer) => {
              try {
                if (layer.setIcon) layer.setIcon(newIcon);
                if (layer.getPopup && layer.getPopup()) {
                  const popupContent = this._buildPopupContent(
                    existing,
                    layer.options && layer.options.data
                      ? layer.options.data
                      : {},
                  );
                  layer.setPopupContent(popupContent);
                }
              } catch (e) {
                console.warn(
                  "Failed updating fullscreen layer marker icon/popup:",
                  e,
                );
              }
            });
          }
        } catch (err) {
          // ignore errors updating fullscreen UI
        }
        this.hideModal("customLegendModal");
        this.showToast(`Legend "${name}" updated successfully`, "success");
        this.addActivityLog(`Updated legend: ${name}`);
        this.editingLegendId = null;
        this.currentLegend = null;
      } else {
        // Create legend
        const legendId = "custom_" + Date.now();
        const legend = {
          id: legendId,
          name,
          symbol,
          color,
          fields,
          custom: true,
        };

        // Save to database and memory
        try {
          await this.dbPut("legends", legend);
        } catch (error) {
          console.warn("Could not save custom legend to database:", error);
        }

        this.legends.set(legendId, legend);

        this.updateLegendSelector();
        this.hideModal("customLegendModal");

        this.showToast(
          `Custom legend "${name}" created successfully`,
          "success",
        );
        this.addActivityLog(`Created custom legend: ${name}`);
      }
    } catch (error) {
      console.error("Error creating custom legend:", error);
      this.showToast("Failed to create custom legend", "error");
    }
  }

  showDataEntryModal(latlng) {
    if (!this.currentLegend) return;

    try {
      const modal = document.getElementById("dataEntryModal");
      if (!modal) {
        console.error("Data entry modal not found");
        return;
      }

      const title = document.getElementById("dataEntryTitle");
      const locationCoords = document.getElementById("locationCoords");

      if (title) title.textContent = `Add ${this.currentLegend.name}`;
      if (locationCoords)
        locationCoords.value = `${latlng.lat.toFixed(6)}, ${latlng.lng.toFixed(
          6,
        )}`;

      // Generate dynamic fields
      const container = document.getElementById("dynamicFields");
      if (container) {
        container.innerHTML = "";

        for (const field of this.currentLegend.fields) {
          const fieldDiv = document.createElement("div");
          fieldDiv.className = "form-group";

          let inputHTML = "";
          switch (field.type) {
            case "textarea":
              inputHTML = `<textarea class="form-control" name="${
                field.name
              }" ${field.required ? "required" : ""}></textarea>`;
              break;
            case "select":
              const options = field.options
                .map((opt) => `<option value="${opt}">${opt}</option>`)
                .join("");
              inputHTML = `<select class="form-control" name="${field.name}" ${
                field.required ? "required" : ""
              }><option value="">Select...</option>${options}</select>`;
              break;
            case "number":
              inputHTML = `<input type="number" class="form-control" name="${
                field.name
              }" ${field.required ? "required" : ""}>`;
              break;
            default:
              inputHTML = `<input type="text" class="form-control" name="${
                field.name
              }" ${field.required ? "required" : ""}>`;
          }

          fieldDiv.innerHTML = `
                        <label class="form-label">${field.label}${
                          field.required ? " *" : ""
                        }</label>
                        ${inputHTML}
                    `;

          container.appendChild(fieldDiv);
        }
      }

      this.currentMarker = { lat: latlng.lat, lng: latlng.lng };
      this.showModal("dataEntryModal");
    } catch (error) {
      console.error("Error showing data entry modal:", error);
      this.showToast("Failed to open data entry form", "error");
    }
  }

  async handleDataEntrySubmit(e) {
    e.preventDefault();

    try {
      const formData = new FormData(e.target);
      const data = {};

      for (const [key, value] of formData.entries()) {
        data[key] = value;
      }

      // Create marker data
      const markerData = {
        legendId: this.currentLegend.id,
        lat: this.currentMarker.lat,
        lng: this.currentMarker.lng,
        data,
        timestamp: new Date().toISOString(),
      };

      // Save to database
      try {
        const result = await this.dbAdd("markers", markerData);
        markerData.id = result;
      } catch (error) {
        console.warn("Could not save marker to database:", error);
        // Use fallback ID
        markerData.id = Date.now() + Math.random();
      }

      // Create map marker
      this.createMarkerFromData(markerData);

      this.hideModal("dataEntryModal");

      this.showToast(
        `${this.currentLegend.name} added successfully`,
        "success",
      );
      this.addActivityLog(
        `Added ${this.currentLegend.name} at ${this.currentMarker.lat.toFixed(
          4,
        )}, ${this.currentMarker.lng.toFixed(4)}`,
      );

      this.currentMarker = null;
    } catch (error) {
      console.error("Error saving marker data:", error);
      this.showToast("Failed to save marker data", "error");
    }
  }

  /**
   * Builds the HTML content for a marker's popup.
   */
  _buildPopupContent(legend, markerData) {
    if (!legend || !markerData) return "";

    let popupContent = `<div style="min-width: 200px;"><h4>${legend.name}</h4>`;

    // Display custom fields from the marker's data
    if (markerData.data) {
      for (const [key, value] of Object.entries(markerData.data)) {
        const field = legend.fields.find((f) => f.name === key);
        const label = field ? field.label : key;
        popupContent += `<p><strong>${label}:</strong> ${value || "N/A"}</p>`;
      }
    }

    // Delete button (use data attribute for delegated handler)
    popupContent += `<button class="btn btn--danger btn--sm marker-delete-btn" data-marker-id="${markerData.id}" style="margin-top: 8px;">Delete</button>`;
    popupContent += `</div>`;

    return popupContent;
  }

  async createMarkersInBatches(markers) {
    if (!Array.isArray(markers) || markers.length === 0) return;

    const chunkSize = Math.max(50, this.markerChunkSize || 200);
    for (let i = 0; i < markers.length; i += chunkSize) {
      const chunk = markers.slice(i, i + chunkSize);
      for (const marker of chunk) {
        this.createMarkerFromData(marker);
      }
      if (i + chunkSize < markers.length) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    }
  }

  createMarkerFromData(markerData) {
    try {
      const legend = this.legends.get(markerData.legendId);
      if (!legend) {
        console.warn("Legend not found for marker:", markerData.legendId);
        return null;
      }

      const iconCacheKey = `${legend.id}|${legend.color}|${legend.symbol}`;
      let icon = this._legendIconCache.get(iconCacheKey);
      if (!icon) {
        icon = L.divIcon({
          className: "custom-marker",
          html: `<div style="background-color: ${legend.color}; color: white; border: 2px solid white; border-radius: 50%; width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; font-weight: bold; font-size: 16px; box-shadow: 0 2px 4px rgba(0,0,0,0.3);">${legend.symbol}</div>`,
          iconSize: [32, 32],
          iconAnchor: [16, 32],
        });
        this._legendIconCache.set(iconCacheKey, icon);
      }

      const marker = L.marker([markerData.lat, markerData.lng], { icon });

      // Build popup content
      const popupContent = this._buildPopupContent(legend, markerData);
      marker.bindPopup(popupContent);

      // NORMAL BEHAVIOR: Add to main map and track in markers Map
      if (this.markerLayer) {
        this.markerLayer.addLayer(marker);
      } else {
        marker.addTo(this.map);
      }
      this.markers.set(markerData.id, { marker, data: markerData });

      return marker; // ALSO return for fullscreen layers
    } catch (error) {
      console.error("Error creating marker:", error);
      return null;
    }
  }

  async deleteMarker(markerId) {
    try {
      // normalize id
      markerId = isNaN(Number(markerId)) ? markerId : Number(markerId);

      // Remove from database
      try {
        await this.dbDelete("markers", markerId);
      } catch (error) {
        console.warn("Could not delete marker from database:", error);
      }

      // Remove from map
      const markerObj = this.markers.get(markerId);
      if (markerObj) {
        try {
          if (markerObj.marker) {
            this.map.removeLayer(markerObj.marker);
          }
        } catch (err) {
          console.warn("Error removing marker from map:", err);
        }
        this.markers.delete(markerId);
      }

      // Remove row from any open table
      try {
        const row = document.querySelector(`tr[data-marker-id="${markerId}"]`);
        if (row && row.parentElement) row.parentElement.removeChild(row);
      } catch (err) {
        // ignore selector issues
      }

      this.showToast("Marker deleted", "success");
    } catch (error) {
      console.error("Error deleting marker:", error);
      this.showToast("Failed to delete marker", "error");
    }
  }

  async handleGeoTiffUpload(e) {
    const files = e.dataTransfer ? e.dataTransfer.files : e.target.files;
    if (!files || files.length === 0) return;

    this.showLoading("Processing GeoTIFF file...");
    await new Promise((resolve) => requestAnimationFrame(resolve));

    for (const file of files) {
      try {
        if (
          !file.name.toLowerCase().endsWith(".tif") &&
          !file.name.toLowerCase().endsWith(".tiff")
        ) {
          this.showToast("Only GeoTIFF files are supported.", "error");
          continue;
        }

        // Read file as ArrayBuffer
        const arrayBuffer = await file.arrayBuffer();

        // Parse GeoTIFF using georaster
        const georaster = await parseGeoraster(arrayBuffer);

        // Remove previous GeoTIFF layer if any
        if (this.geotiffLayer) {
          this.map.removeLayer(this.geotiffLayer);
        }

        // Create and add GeoRasterLayer with custom options
        this.geotiffLayer = new GeoRasterLayer({
          georaster,
          resolution: 256, // smaller values = sharper detail (try 128 or 64)
          opacity: 1.0,
        });
        this.geotiffLayer.addTo(this.map);

        // Fit map to raster bounds
        this.map.fitBounds(this.geotiffLayer.getBounds());

        this.showToast(
          `GeoTIFF "${file.name}" rendered successfully.`,
          "success",
        );
        this.addActivityLog(`Rendered GeoTIFF: ${file.name}`);

        const overlay = document.getElementById("mapOverlay");
        if (overlay) overlay.style.display = "none";
      } catch (error) {
        console.error("Error processing file:", file.name, error);
        this.showToast(`Error processing ${file.name}`, "error");
      }
    }

    this.hideLoading();
  }

  async showAllMarkersOnMap() {
    try {
      const markers = await this.dbGetAll("markers");

      if (!this.map) {
        console.error("Map not initialized");
        return;
      }

      // Clear existing markers layer if any
      if (this.markerLayer) {
        this.markerLayer.clearLayers();
      } else {
        // If this.markerLayer doesn't exist, create a new layer group for markers
        this.markerLayer = L.layerGroup().addTo(this.map);
      }

      // Loop through all markers in DB and add each to the map using your usual method
      for (const marker of markers) {
        this._addMarkerToMap(marker); // Use your existing method that adds a marker with correct icon and legend
      }

      // Adjust map view to fit all markers if any exist
      const allLatLngs = markers.map((m) => [m.lat, m.lng]);
      if (allLatLngs.length > 0) {
        const bounds = L.latLngBounds(allLatLngs);
        this.map.fitBounds(bounds.pad(0.2), { maxZoom: 15 });
      }
    } catch (error) {
      console.error("Error loading markers on map:", error);
      this.showToast("Failed to load markers on map", "error");
    }
  }

  async showViewDataModal() {
    try {
      const markers = await this.dbGetAll("markers");
      const tableBody = document.getElementById("dataTableBody");
      const tableHead = document.getElementById("dataTableHead");

      if (!tableBody || !tableHead) {
        console.error("Table body or head not found");
        return;
      }

      tableBody.innerHTML = "";
      tableHead.innerHTML = "";

      const selectedLegend = this.currentLegend;
      if (!selectedLegend) {
        this.showToast("Please select a legend to view its data", "warning");
        return;
      }

      const filteredMarkers = markers.filter(
        (m) => m.legendId === selectedLegend.id,
      );

      // Define headers in order
      const headerFields = [
        { label: "Latitude", name: "lat" },
        { label: "Longitude", name: "lng" },
        ...selectedLegend.fields,
      ];

      const headerRow = document.createElement("tr");
      let headerHTML = "";
      headerFields.forEach((f) => {
        headerHTML += `<th>${f.label}</th>`;
      });
      headerHTML += "<th>Created</th><th>Actions</th>";
      headerRow.innerHTML = headerHTML;
      tableHead.appendChild(headerRow);

      if (filteredMarkers.length === 0) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");
        cell.colSpan = headerRow.children.length;
        cell.textContent = `No data found for legend: ${selectedLegend.name}`;
        row.appendChild(cell);
        tableBody.appendChild(row);
      } else {
        for (const marker of filteredMarkers) {
          const row = document.createElement("tr");
          row.dataset.markerId = marker.id;

          headerFields.forEach((field) => {
            const cell = document.createElement("td");
            let value;
            if (field.name === "lat" || field.name === "lng") {
              value = marker[field.name] ? marker[field.name].toFixed(6) : "";
            } else {
              value = marker.data?.[field.name] ?? "";
            }
            cell.textContent = value;
            cell.dataset.field = field.name; // Crucial for identifying the data
            cell.classList.add("editable-cell"); // Mark cell as editable
            row.appendChild(cell);
          });

          // Add non-editable "Created" and "Actions" cells
          const createdCell = document.createElement("td");
          createdCell.textContent = new Date(
            marker.timestamp,
          ).toLocaleDateString();
          row.appendChild(createdCell);

          const actionsCell = document.createElement("td");
          actionsCell.innerHTML = `
                    <div class="action-buttons">
                        <button class="btn btn--outline btn-icon view-marker-btn" data-lat="${marker.lat}" data-lng="${marker.lng}" title="View on map">👁️</button>
                        <button class="btn btn--outline btn-icon btn--danger delete-marker-table-btn" data-marker-id="${marker.id}" title="Delete">🗑️</button>
                    </div>`;
          row.appendChild(actionsCell);

          tableBody.appendChild(row);
        }
      }

      // Use a single event listener on the table body for making cells editable
      tableBody.onclick = function (event) {
        const target = event.target;
        // Check if the clicked element is a TD with a 'data-field' attribute
        if (target && target.tagName === "TD" && target.dataset.field) {
          target.contentEditable = true;
          target.focus();

          // When the user clicks away, make the cell non-editable again
          target.onblur = () => {
            target.contentEditable = false;
          };
        }
      };

      this.showModal("viewDataModal");
    } catch (error) {
      console.error("Error showing view data modal:", error);
      this.showToast("Failed to load data table", "error");
    }
  }

  viewMarkerOnMap(lat, lng) {
    try {
      this.map.setView([lat, lng], 11);
      this.hideModal("viewDataModal");
      this.addActivityLog(
        `Viewed marker at ${lat.toFixed(4)}, ${lng.toFixed(4)}`,
      );
    } catch (error) {
      console.error("Error viewing marker on map:", error);
    }
  }

  async exportToExcel() {
    try {
      // Check if XLSX is available
      if (typeof XLSX === "undefined") {
        this.showToast(
          "Excel export library not loaded. Please refresh the page.",
          "error",
        );
        return;
      }

      this.showLoading("Exporting data...");

      const markers = await this.dbGetAll("markers");
      if (markers.length === 0) {
        this.hideLoading();
        this.showToast("No data to export", "warning");
        return;
      }

      const workbook = XLSX.utils.book_new();

      // Group markers by legend
      const groupedData = {};
      for (const marker of markers) {
        const legend = this.legends.get(marker.legendId);
        if (!legend) continue;

        if (!groupedData[legend.name]) {
          groupedData[legend.name] = [];
        }

        const row = {
          Latitude: marker.lat,
          Longitude: marker.lng,
          Created: new Date(marker.timestamp).toLocaleString(),
          ...marker.data,
        };

        groupedData[legend.name].push(row);
      }

      // Create worksheets
      for (const [legendName, data] of Object.entries(groupedData)) {
        const worksheet = XLSX.utils.json_to_sheet(data);
        const sheetName = legendName.substring(0, 31); // Excel sheet name limit
        XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
      }

      // Download file
      const fileName = `mapping_data_${
        new Date().toISOString().split("T")[0]
      }.xlsx`;
      XLSX.writeFile(workbook, fileName);

      this.hideLoading();
      this.showToast("Data exported successfully", "success");
      this.addActivityLog("Exported data to Excel");
    } catch (error) {
      this.hideLoading();
      console.error("Export error:", error);
      this.showToast("Failed to export data: " + error.message, "error");
    }
  }

  async clearAllData() {
    if (
      !confirm(
        "Are you sure you want to clear all markers and legends? This cannot be undone.",
      )
    ) {
      return;
    }

    try {
      // Clear markers from database
      try {
        await this.dbClear("markers");
      } catch (error) {
        console.warn("Could not clear markers from database:", error);
      }

      // Clear legends from database
      try {
        await this.dbClear("legends");
      } catch (error) {
        console.warn("Could not clear legends from database:", error);
      }

      // Remove markers from map
      for (const [id, markerObj] of this.markers) {
        this.map.removeLayer(markerObj.marker);
      }
      this.markers.clear();

      // Remove legend layers from map
      for (const [id, layerGroup] of this.legendLayers) {
        if (this.map.hasLayer(layerGroup)) {
          this.map.removeLayer(layerGroup);
        }
      }

      // Clear legends and legend layers from memory
      this.legends.clear();
      this.legendLayers.clear();

      // Reload default legends only
      await this.loadLegends();

      this.showToast("All data and legends cleared successfully", "success");
      this.addActivityLog("Cleared all data and legends");
    } catch (error) {
      console.error("Error clearing data:", error);
      this.showToast("Failed to clear data", "error");
    }
  }

  addActivityLog(message) {
    try {
      const log = document.getElementById("activityLog");
      if (!log) return;

      const item = document.createElement("p");
      item.className = "activity-item";
      item.textContent = `${new Date().toLocaleTimeString()}: ${message}`;

      log.insertBefore(item, log.firstChild);

      // Keep only last 10 items
      while (log.children.length > 10) {
        log.removeChild(log.lastChild);
      }
    } catch (error) {
      console.warn("Error adding activity log:", error);
    }
  }

  showModal(modalId) {
    try {
      const modal = document.getElementById(modalId);
      if (modal) {
        modal.classList.remove("hidden");
        document.body.style.overflow = "hidden";
      }
    } catch (error) {
      console.error("Error showing modal:", error);
    }
  }

  hideModal(modalId) {
    try {
      const modal = document.getElementById(modalId);
      if (modal) {
        modal.classList.add("hidden");
        document.body.style.overflow = "";
      }
    } catch (error) {
      console.error("Error hiding modal:", error);
    }
  }

  showLoading(message = "Loading...") {
    try {
      const overlay = document.getElementById("loadingOverlay");
      if (overlay) {
        const messageElement = overlay.querySelector("p");
        if (messageElement) messageElement.textContent = message;
        overlay.classList.remove("hidden");
      }
    } catch (error) {
      console.warn("Error showing loading:", error);
    }
  }

  hideLoading() {
    try {
      const overlay = document.getElementById("loadingOverlay");
      if (overlay) {
        overlay.classList.add("hidden");
      }
    } catch (error) {
      console.warn("Error hiding loading:", error);
    }
  }

  showToast(message, type = "info") {
    try {
      const container = document.getElementById("toastContainer");
      if (!container) return;

      const toast = document.createElement("div");
      toast.className = `toast toast--${type}`;
      toast.innerHTML = `
                <span>${message}</span>
                <button onclick="this.parentElement.remove()" style="background: none; border: none; color: inherit; cursor: pointer; font-size: 18px; margin-left: 12px;">×</button>
            `;

      container.appendChild(toast);

      // Auto-remove after 5 seconds
      setTimeout(() => {
        if (toast.parentElement) {
          toast.remove();
        }
      }, 5000);
    } catch (error) {
      console.warn("Error showing toast:", error);
    }
  }
  /**
   * Adds a new, empty, editable row to the data table for direct entry.
   */
  addNewRowToDataTable() {
    const tableBody = document.getElementById("dataTableBody");
    const selectedLegend = this.currentLegend;

    if (!tableBody || !selectedLegend) {
      this.showToast(
        "Cannot add a new record without a selected legend.",
        "warning",
      );
      return;
    }

    // Create a new row, mark it as 'unsaved'
    const row = document.createElement("tr");
    row.dataset.isNew = "true";

    // Add cells for Lat/Lng
    let newRowHtml = `
        <td><input type="number" step="any" class="table-input" placeholder="Latitude" data-field="lat" required></td>
        <td><input type="number" step="any" class="table-input" placeholder="Longitude" data-field="lng" required></td>
    `;

    // Add cells for legend-specific fields
    selectedLegend.fields.forEach((field) => {
      newRowHtml += `<td><input type="text" class="table-input" placeholder="${
        field.label
      }" data-field="${field.name}" ${field.required ? "required" : ""}></td>`;
    });

    // Add a placeholder for 'Created' and a 'Save' button for 'Actions'
    newRowHtml += `
        <td>N/A</td>
        <td><button class="btn btn--success save-new-marker-btn">Save</button></td>
    `;

    row.innerHTML = newRowHtml;
    tableBody.appendChild(row); // Add to the top or bottom as you prefer
  }

  /**
   * Saves new marker data entered directly into the table.
   */
  async saveNewMarkerFromTable(buttonElement) {
    const row = buttonElement.closest("tr");
    const inputs = row.querySelectorAll("input[data-field]");
    const selectedLegend = this.currentLegend;

    const markerData = {
      legendId: selectedLegend.id,
      lat: null,
      lng: null,
      data: {},
      timestamp: new Date().toISOString(),
    };

    let isValid = true;
    inputs.forEach((input) => {
      const fieldName = input.dataset.field;
      const value = input.value.trim();

      if (input.required && !value) {
        isValid = false;
        input.style.borderColor = "red";
      } else {
        input.style.borderColor = ""; // Reset border color
      }

      if (fieldName === "lat") {
        markerData.lat = parseFloat(value);
      } else if (fieldName === "lng") {
        markerData.lng = parseFloat(value);
      } else {
        markerData.data[fieldName] = value;
      }
    });

    if (!isValid || isNaN(markerData.lat) || isNaN(markerData.lng)) {
      this.showToast(
        "Please fill all required fields, including valid Latitude and Longitude.",
        "error",
      );
      return;
    }

    try {
      // Save to database
      const newId = await this.dbAdd("markers", markerData);
      markerData.id = newId;

      // Create marker on map
      this.createMarkerFromData(markerData);

      // Refresh the table to show the new saved entry correctly
      this.showViewDataModal();
      this.showToast("New record added successfully!", "success");
    } catch (error) {
      console.error("Error saving new marker from table:", error);
      this.showToast("Failed to save the new record.", "error");
    }
  }

  /**
   * Updates existing marker data when table input is changed.
   */
  async updateMarkerFromTable(markerId, fieldName, value) {
    try {
      markerId = isNaN(Number(markerId)) ? markerId : Number(markerId);
      const marker = await this.dbGet("markers", markerId);
      if (!marker) {
        console.warn(`Marker with ID ${markerId} not found during update.`);
        return;
      }

      let isUpdated = false;
      // Handle latitude and longitude updates
      if (fieldName === "lat" || fieldName === "lng") {
        const numValue = parseFloat(value);
        if (!isNaN(numValue) && marker[fieldName] !== numValue) {
          marker[fieldName] = numValue;
          isUpdated = true;
        }
        // Handle custom data field updates
      } else {
        if (!marker.data) {
          marker.data = {};
        }
        if (marker.data[fieldName] !== value) {
          marker.data[fieldName] = value;
          isUpdated = true;
        }
      }

      // Only write to the database and update the map if a change was made
      if (isUpdated) {
        await this.dbPut("markers", marker);

        const markerOnMap = this.markers.get(markerId);
        if (markerOnMap) {
          // If coordinates changed, move the marker on the map
          if (fieldName === "lat" || fieldName === "lng") {
            markerOnMap.marker.setLatLng([marker.lat, marker.lng]);
          }

          // Refresh the marker's popup content
          const legend = this.legends.get(marker.legendId);
          const newPopupContent = this._buildPopupContent(legend, marker);
          markerOnMap.marker.setPopupContent(newPopupContent);
        }
      }
    } catch (error) {
      // Log errors to the console without showing a toast to the user
      console.error(
        `Error updating field '${fieldName}' for marker ${markerId}:`,
        error,
      );
      // Throw the error so the main save function knows something went wrong
      throw error;
    }
  }

  async deleteMarkerFromTable(markerId, rowEl) {
    try {
      markerId = isNaN(Number(markerId)) ? markerId : Number(markerId);
      await this.dbDelete("markers", markerId);

      // Remove marker from map
      if (this.markers && this.markers.has(markerId)) {
        const markerObj = this.markers.get(markerId);
        if (markerObj.marker) {
          markerObj.marker.remove();
        }
        this.markers.delete(markerId);
      }

      if (rowEl) rowEl.remove();

      this.showToast("Marker deleted successfully.", "success");
    } catch (err) {
      console.error("Error deleting marker:", err);
      this.showToast("Failed to delete marker.", "error");
    }
  }

  async saveAllLegendDataChanges() {
    try {
      const rows = document.querySelectorAll("#dataTableBody tr");
      if (rows.length === 0 || !rows[0].dataset.markerId) {
        this.showToast("No data to save.", "info");
        this.hideModal("viewDataModal");
        return;
      }

      this.showToast("Saving changes...", "info");

      for (const row of rows) {
        const markerId = row.dataset.markerId;
        if (!markerId) continue;

        const cells = row.querySelectorAll("td[data-field]");
        for (const cell of cells) {
          const fieldName = cell.dataset.field;
          const value = cell.textContent;

          // The updateMarkerFromTable function will handle the actual data update
          await this.updateMarkerFromTable(markerId, fieldName, value);
        }
      }

      this.showToast("All changes saved successfully.", "success");
      this.hideModal("viewDataModal");
    } catch (error) {
      console.error("Error saving legend data changes:", error);
      this.showToast("An error occurred while saving changes.", "error");
    }
  }

  // ===== Excel Import Functionality =====
  async importDataFromExcel(file) {
    try {
      this.showLoading("Importing Excel data...");

      if (typeof XLSX === "undefined") {
        throw new Error("Excel library not loaded");
      }

      const reader = new FileReader();
      reader.onload = async (event) => {
        try {
          const data = new Uint8Array(event.target.result);
          const workbook = XLSX.read(data, { type: "array" });

          let totalImportedCount = 0;
          const results = [];

          for (const sheetName of workbook.SheetNames) {
            const worksheet = workbook.Sheets[sheetName];
            const sheetData = XLSX.utils.sheet_to_json(worksheet);

            if (sheetData.length === 0) continue;

            // Try to find a matching legend by name
            let legend = null;
            for (const leg of this.legends.values()) {
              if (leg.name === sheetName) {
                legend = leg;
                break;
              }
            }

            // If no legend found, create one automatically from sheet name
            if (!legend) {
              const firstRow = sheetData[0];
              const columnNames = Object.keys(firstRow);

              // Filter out Latitude and Longitude columns
              const dataColumns = columnNames.filter(
                (col) =>
                  col.toLowerCase() !== "latitude" &&
                  col.toLowerCase() !== "longitude",
              );

              // Create fields from remaining columns
              const fields = dataColumns.map((colName) => ({
                name: colName.toLowerCase().replace(/\s+/g, "_"),
                label: colName,
                type: "text",
                required: false,
              }));

              // Create legend with first letters of first 1-3 words as symbol
              const words = sheetName.trim().split(/\s+/);
              const symbol = words
                .slice(0, 3)
                .map((word) => word.charAt(0).toUpperCase())
                .join("");
              const legendId = "excel_" + Date.now() + "_" + Math.random();
              const colors = [
                "#2E8B57",
                "#4169E1",
                "#DC143C",
                "#FF8C00",
                "#FFD700",
                "#32CD32",
                "#FF1493",
              ];
              const randomColor =
                colors[Math.floor(Math.random() * colors.length)];

              legend = {
                id: legendId,
                name: sheetName,
                symbol,
                color: randomColor,
                fields,
                custom: true,
              };

              // Save to database and in-memory map
              try {
                await this.dbPut("legends", legend);
              } catch (error) {
                console.warn("Could not save legend to database:", error);
              }
              this.legends.set(legendId, legend);
              results.push(
                `✓ Created new legend "${sheetName}" with symbol "${symbol}"`,
              );
            }

            // Import markers from sheet
            let sheetImportedCount = 0;
            for (const row of sheetData) {
              try {
                const lat = parseFloat(row.Latitude || row.latitude);
                const lng = parseFloat(row.Longitude || row.longitude);

                if (isNaN(lat) || isNaN(lng)) {
                  continue;
                }

                const markerData = {};
                for (const field of legend.fields) {
                  const value = row[field.label] || row[field.name] || "";
                  markerData[field.name] = value;
                }

                // Create marker in database
                const markerId = await this.dbAdd("markers", {
                  legendId: legend.id,
                  lat,
                  lng,
                  data: markerData,
                  timestamp: Date.now(),
                });

                // Don't add markers to map during import - they'll appear when legend is selected
                // this.createMarkerFromData({
                //   id: markerId,
                //   legendId: legend.id,
                //   lat,
                //   lng,
                //   data: markerData,
                //   timestamp: Date.now(),
                // });
                sheetImportedCount++;
                totalImportedCount++;
              } catch (error) {
                console.warn("Failed to import row:", error);
              }
            }

            results.push(
              `✓ Imported ${sheetImportedCount} markers from "${sheetName}"`,
            );
          }

          // Update legend selector
          await this.loadLegends();
          this.updateLegendSelector();

          this.hideLoading();
          this.showToast(results.join("\n"), "success");
          this.addActivityLog(
            `Imported ${totalImportedCount} markers from Excel`,
          );
        } catch (error) {
          this.hideLoading();
          console.error("Error parsing Excel file:", error);
          this.showToast(
            "Failed to parse Excel file: " + error.message,
            "error",
          );
        }
      };
      reader.readAsArrayBuffer(file);
    } catch (error) {
      this.hideLoading();
      console.error("Import error:", error);
      this.showToast("Failed to import Excel file: " + error.message, "error");
    }
  }

  // ===== Legend Properties Editor =====
  showEditLegendPropertiesModal() {
    const modal = document.getElementById("editLegendPropertiesModal");
    const selector = document.getElementById("editLegendSelector");

    // Populate legend selector
    selector.innerHTML = '<option value="">Choose a legend to edit</option>';
    for (const [id, legend] of this.legends) {
      const option = document.createElement("option");
      option.value = id;
      option.textContent = legend.name;
      selector.appendChild(option);
    }

    this.showModal("editLegendPropertiesModal");
  }

  loadLegendPropertiesForEdit(legendId) {
    const container = document.getElementById("legendPropertiesContainer");
    const legend = this.legends.get(legendId);

    if (!legend) {
      container.style.display = "none";
      return;
    }

    // Populate form fields
    document.getElementById("editLegendName").value = legend.name;
    document.getElementById("editLegendSymbol").value = legend.symbol;
    document.getElementById("editLegendColor").value = legend.color;

    // Populate fields list
    const fieldsContainer = document.getElementById("editLegendFields");
    fieldsContainer.innerHTML = "";

    for (const field of legend.fields) {
      const fieldDiv = document.createElement("div");
      fieldDiv.className = "edit-legend-field";
      fieldDiv.style.padding = "10px";
      fieldDiv.style.borderBottom = "1px solid #ddd";
      fieldDiv.innerHTML = `
        <div class="form-group">
          <label class="form-label">${field.label}</label>
          <input type="text" class="form-control" value="${field.label}" data-field-label="${field.name}" />
          <small style="display: block; margin-top: 5px; color: #666;">Field name: ${field.name}</small>
        </div>
      `;
      fieldsContainer.appendChild(fieldDiv);
    }

    container.style.display = "block";
  }

  async handleEditLegendPropertiesSubmit(e) {
    e.preventDefault();

    const legendId = document.getElementById("editLegendSelector").value;
    if (!legendId) {
      this.showToast("Please select a legend to edit", "warning");
      return;
    }

    const legend = this.legends.get(legendId);
    if (!legend) {
      this.showToast("Legend not found", "error");
      return;
    }

    try {
      // Update legend properties
      legend.name = document.getElementById("editLegendName").value;
      legend.symbol = document.getElementById("editLegendSymbol").value;
      legend.color = document.getElementById("editLegendColor").value;

      // Update field labels
      const fieldInputs = document.querySelectorAll(".edit-legend-field input");
      fieldInputs.forEach((input, index) => {
        if (index < legend.fields.length) {
          legend.fields[index].label = input.value;
        }
      });

      // Save to database
      await this.dbPut("legends", legend);

      // Update in-memory map
      this.legends.set(legendId, legend);

      // Update legend selector
      await this.loadLegends();
      this.updateLegendSelector();

      this.showToast("Legend properties updated successfully", "success");
      this.hideModal("editLegendPropertiesModal");
      this.addActivityLog("Updated legend properties for " + legend.name);
    } catch (error) {
      console.error("Error updating legend properties:", error);
      this.showToast(
        "Failed to update legend properties: " + error.message,
        "error",
      );
    }
  }
}

// Global app instance
let app;

// Initialize app when DOM is loaded
document.addEventListener("DOMContentLoaded", async () => {
  try {
    app = new OfflineMappingApp();
    await app.init();
  } catch (error) {
    console.error("Failed to initialize app:", error);
    // Show error message to user
    const errorDiv = document.createElement("div");
    errorDiv.style.cssText =
      "position: fixed; top: 50%; left: 50%; transform: translate(-50%,-50%); background: #ff4444; color: white; padding: 20px; border-radius: 8px; z-index: 9999;";
    errorDiv.textContent =
      "Failed to initialize application. Please refresh the page.";
    document.body.appendChild(errorDiv);
  }
});

// Register service worker for offline functionality (if available)
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {
    console.log(
      "Service worker registration failed - this is normal in development",
    );
  });
}
