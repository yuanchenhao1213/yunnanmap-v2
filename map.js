(() => {
    const {abs, atan, cos, exp, floor, log, max, min, PI, pow, sin} = Math;
    const WORLD = 256;
    const toRadians = PI / 180;
    const tilesets = {
        satellite: {
            name: 'Esri World Imagery',
            link: 'https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9',
            urls: (x, y, z) => [
                'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/' + z + '/' + y + '/' + x,
                'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/' + z + '/' + y + '/' + x
            ]
        }
    };

    // NASA GIBS Blue Marble, Web Mercator z=8, x=197…203, y=106…112.
    // Packaged with the application so file:// and offline viewing both work.
    const offlineImagery = {
        url: 'imagery/yunnan-blue-marble.jpg',
        name: 'NASA GIBS · Blue Marble',
        link: 'https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-topography/',
        bounds: {left: 197 / 256, top: 106 / 256, right: 204 / 256, bottom: 113 / 256}
    };

    function project([lat, lng]) {
        const s = sin(lat * toRadians);
        return [(lng + 180) / 360, .5 - log((1 + s) / (1 - s)) / (4 * PI)];
    }

    function latitude(y) {
        return (2 * atan(exp((.5 - y) * 2 * PI)) - PI / 2) / toRadians;
    }

    function routeCurve(points) {
        const output = [];
        for (let index = 0; index < points.length - 1; index++) {
            const start = points[index];
            const end = points[index + 1];
            const previous = points[index - 1] || start;
            const next = points[index + 2] || end;
            for (let step = 0; step < 16; step++) {
                const t = step / 16;
                output.push(start.map((value, axis) => {
                    const outgoing = .24 * (end[axis] - previous[axis]);
                    const incoming = .24 * (next[axis] - value);
                    const difference = end[axis] - value;
                    return value + t * (
                        outgoing + t * (3 * difference - 2 * outgoing - incoming +
                        t * (-2 * difference + outgoing + incoming))
                    );
                }));
            }
        }
        return [...output, points.at(-1)];
    }

    class AtlasMap {
        constructor({canvas, tooltip, scale, status, attribution, data, select}) {
            this.canvas = canvas;
            this.context = canvas.getContext('2d');
            this.tooltip = tooltip;
            this.scale = scale;
            this.status = status;
            this.attribution = attribution;
            this.entryClick = select;
            this.visible = data.entries;
            this.routes = data.routes.map(route => ({
                ...route,
                paths: route.segments.map(points => routeCurve(points).map(project))
            }));
            this.routeById = new Map(this.routes.map(route => [route.id, route]));
            this.features = data.boundary.features.map(feature => {
                const {coordinates, type} = feature.geometry;
                const polygons = type === 'Polygon' ? [coordinates] : coordinates;
                const {name, centroid, center} = feature.properties;
                return {
                    rings: polygons.flatMap(polygon => polygon.map(ring => ring.map(([lng, lat]) => project([lat, lng])))),
                    label: name.replace(/市$/, '').replace(/(傣族景颇族|傈僳族|藏族|彝族哈尼族|哈尼族彝族|壮族苗族|白族|彝族|傣族)自治州$/, ''),
                    labelPoint: centroid || center ? project([...(centroid || center)].reverse()) : null
                };
            });
            this.bounds = this.measure();
            this.mode = 'atlas';
            this.cache = new Map();
            this.offlineState = 'idle';
            this.attributionKey = '';
            this.loadOfflineImagery();
            this.hits = [];
            this.pointerLocations = new Map();
            this.zoom = 6;
            this.hasResized = false;
            this.observeSize();
            this.bindControls();
            window.addEventListener('online', () => {
                if (this.mode === 'satellite') this.retryImagery();
            });
        }

        measure() {
            const limits = {left: 1, right: 0, top: 1, bottom: 0};
            for (const {rings} of this.features) {
                for (const ring of rings) {
                    for (const [x, y] of ring) {
                        limits.left = min(limits.left, x);
                        limits.right = max(limits.right, x);
                        limits.top = min(limits.top, y);
                        limits.bottom = max(limits.bottom, y);
                    }
                }
            }
            return limits;
        }

        observeSize() {
            const resize = () => {
                const width = this.canvas.clientWidth;
                const height = this.canvas.clientHeight;
                if (!width || !height) return;
                const ratio = min(devicePixelRatio || 1, 2);
                this.width = width;
                this.height = height;
                this.ratio = ratio;
                this.canvas.width = Math.round(width * ratio);
                this.canvas.height = Math.round(height * ratio);
                this.minZoom = this.overviewZoom();
                if (!this.hasResized || this.overview) this.reset();
                else this.requestDraw();
                this.hasResized = true;
            };
            resize();
            this.resizeObserver = new ResizeObserver(resize);
            this.resizeObserver.observe(this.canvas);
        }

        overviewZoom() {
            const {left, right, top, bottom} = this.bounds;
            const compact = this.width < 550;
            const area = min(
                this.width * (compact ? .88 : .79) / (right - left),
                this.height * (compact ? .69 : .82) / (bottom - top)
            );
            return Math.log2(area / WORLD);
        }

        reset() {
            const {left, right, top, bottom} = this.bounds;
            this.center = [(left + right) / 2, (top + bottom) / 2];
            this.zoom = this.minZoom;
            this.overview = true;
            this.hideTooltip();
            this.requestDraw();
        }

        get worldSize() { return WORLD * pow(2, this.zoom); }

        pixel([x, y]) {
            return [(x - this.center[0]) * this.worldSize + this.width / 2,
                (y - this.center[1]) * this.worldSize + this.height / 2 - 5];
        }

        world([x, y]) {
            return [(x - this.width / 2) / this.worldSize + this.center[0],
                (y - this.height / 2 + 5) / this.worldSize + this.center[1]];
        }

        constrain() {
            const {left, right, top, bottom} = this.bounds;
            const pad = .005;
            this.center[0] = min(right + pad, max(left - pad, this.center[0]));
            this.center[1] = min(bottom + pad, max(top - pad, this.center[1]));
        }

        shift(x, y) {
            this.center[0] -= x / this.worldSize;
            this.center[1] -= y / this.worldSize;
            this.constrain();
            this.overview = false;
            this.hideTooltip();
            this.requestDraw();
        }

        zoomBy(delta, point = [this.width / 2, this.height / 2]) {
            if (this.zoom + delta <= this.minZoom && delta < 0) {
                this.reset();
                return;
            }
            const anchor = this.world(point);
            this.zoom = min(14, max(this.minZoom, this.zoom + delta));
            const after = this.world(point);
            this.center[0] += anchor[0] - after[0];
            this.center[1] += anchor[1] - after[1];
            this.constrain();
            this.overview = false;
            this.hideTooltip();
            this.requestDraw();
        }

        focus(position, zoom = 9.5) {
            this.center = project(position);
            this.zoom = max(this.zoom, zoom);
            this.overview = false;
            this.hideTooltip();
            this.requestDraw();
        }

        fitRoute(id) {
            const route = this.routeById.get(id);
            if (!route) {
                this.reset();
                return;
            }
            const positions = route.segments.flat().map(project);
            const x = positions.map(point => point[0]);
            const y = positions.map(point => point[1]);
            const left = min(...x);
            const right = max(...x);
            const top = min(...y);
            const bottom = max(...y);
            const width = this.canvas.clientWidth || this.width;
            const height = this.canvas.clientHeight || this.height;
            const scale = min(width * .78 / (right - left), height * .66 / (bottom - top));
            this.center = [(left + right) / 2, (top + bottom) / 2];
            this.zoom = min(10, max(this.minZoom, Math.log2(scale / WORLD)));
            this.overview = false;
            this.hideTooltip();
            this.requestDraw();
        }

        setEntries(entries, route) {
            this.visible = entries;
            this.route = route;
            this.hideTooltip();
            this.requestDraw();
        }

        setSelection(entry) {
            this.selection = entry?.id;
            this.requestDraw();
        }

        setMode(mode) {
            this.mode = mode;
            if (tilesets[mode]) {
                if (this.offlineState === 'error') this.loadOfflineImagery();
                this.retryImagery();
            } else {
                this.updateAttribution(false, false);
                this.status.textContent = '';
            }
            this.requestDraw();
        }

        loadOfflineImagery() {
            const image = new Image();
            this.offlineImage = image;
            this.offlineState = 'pending';
            image.onload = () => {
                this.offlineState = 'ready';
                this.requestDraw();
            };
            image.onerror = () => {
                this.offlineState = 'error';
                this.requestDraw();
            };
            image.src = offlineImagery.url;
        }

        updateAttribution(offline, online) {
            const key = (offline ? 'nasa' : '') + (online ? 'esri' : '');
            if (this.attributionKey === key) return;
            this.attributionKey = key;
            this.attribution.replaceChildren();
            const sources = [offline && offlineImagery, online && tilesets.satellite].filter(Boolean);
            sources.forEach((source, index) => {
                if (index) this.attribution.append(' · ');
                const link = document.createElement('a');
                link.href = source.link;
                link.target = '_blank';
                link.rel = 'noopener';
                link.textContent = source.name;
                this.attribution.append(link);
            });
        }

        retryImagery() {
            for (const [key, tile] of this.cache) {
                if (tile.status === 'error') this.cache.delete(key);
            }
            this.requestDraw();
        }

        requestDraw() {
            if (this.frame || !this.width) return;
            this.frame = requestAnimationFrame(() => {
                this.frame = null;
                this.draw();
            });
        }

        trace(path, points, close) {
            for (let index = 0; index < points.length; index++) {
                const [x, y] = this.pixel(points[index]);
                if (index === 0) path.moveTo(x, y);
                else path.lineTo(x, y);
            }
            if (close) path.closePath();
        }

        draw() {
            const ctx = this.context;
            ctx.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
            const light = ctx.createRadialGradient(this.width * .57, this.height * .47, 0,
                this.width * .57, this.height * .47, max(this.width, this.height) * .7);
            light.addColorStop(0, '#3b5650');
            light.addColorStop(.65, '#213b38');
            light.addColorStop(1, '#142c2a');
            ctx.fillStyle = light;
            ctx.fillRect(0, 0, this.width, this.height);

            const province = new Path2D();
            const regions = this.features.map(region => {
                const path = new Path2D();
                region.rings.forEach(ring => this.trace(path, ring, true));
                province.addPath(path);
                return {...region, path};
            });
            this.drawRegions(province, regions);
            if (this.mode !== 'atlas') this.drawTiles(province);
            this.drawGrid();
            this.drawRegionLabels(regions);
            this.drawRoutes();
            this.drawStations();
            this.updateScale();
        }

        drawRegions(province, regions) {
            const ctx = this.context;
            ctx.save();
            ctx.fillStyle = '#5f7868';
            ctx.shadowColor = '#091b18';
            ctx.shadowBlur = 24;
            ctx.shadowOffsetY = 5;
            ctx.fill(province);
            ctx.restore();

            const palette = ['#536e5a', '#637b64', '#607761', '#607960', '#6c7c64', '#637b6a', '#5a765f', '#64795e'];
            regions.forEach(({path}, index) => {
                ctx.fillStyle = palette[index % palette.length];
                ctx.fill(path, 'evenodd');
                ctx.lineWidth = 1;
                ctx.strokeStyle = '#c9c7a88a';
                ctx.stroke(path);
            });
        }

        drawGrid() {
            const ctx = this.context;
            const [left, top] = this.world([0, 0]);
            const [right, bottom] = this.world([this.width, this.height]);
            const start = 360 * left - 180;
            const end = 360 * right - 180;
            const low = latitude(bottom);
            const high = latitude(top);
            const step = this.zoom > 9 ? .25 : 1;
            ctx.beginPath();
            ctx.strokeStyle = '#e4e8ca24';
            ctx.fillStyle = '#d7debc90';
            ctx.lineWidth = 1;
            ctx.font = '10px Georgia, serif';
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            for (let lng = Math.ceil(start / step) * step; lng < end; lng += step) {
                const [x] = this.pixel(project([0, lng]));
                ctx.moveTo(x, 0);
                ctx.lineTo(x, this.height);
                if (x > 139 && x < this.width - 45) ctx.fillText(lng + '° E', x + 4, 7);
            }
            for (let lat = Math.ceil(low / step) * step; lat < high; lat += step) {
                const [, y] = this.pixel(project([lat, 0]));
                ctx.moveTo(0, y);
                ctx.lineTo(this.width, y);
                if (y > 87 && y < this.height - 90) ctx.fillText(lat + '° N', 5, y + 3);
            }
            ctx.stroke();
        }

        drawRegionLabels(regions) {
            const ctx = this.context;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = (this.width < 550 ? '10' : '12') + 'px "Microsoft YaHei", sans-serif';
            ctx.lineWidth = 3;
            ctx.strokeStyle = '#293e36bf';
            ctx.fillStyle = '#eee8c9cf';
            for (const {label, labelPoint} of regions) {
                if (!labelPoint) continue;
                if (this.width < 550 && this.overview && !['昆明', '大理', '普洱', '迪庆', '文山', '昭通', '保山'].includes(label)) continue;
                const [x, y] = this.pixel(labelPoint);
                ctx.strokeText(label, x, y);
                ctx.fillText(label, x, y);
            }
        }

        drawRoutes() {
            const ctx = this.context;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            for (const {id, color, paths} of this.routes) {
                if (this.route && id !== this.route) continue;
                const path = new Path2D();
                for (const points of paths) this.trace(path, points, false);
                ctx.setLineDash([]);
                ctx.lineWidth = 5;
                ctx.strokeStyle = '#233a31be';
                ctx.stroke(path);
                ctx.setLineDash([7, 5]);
                ctx.lineWidth = this.route ? 2.8 : 2.1;
                ctx.strokeStyle = color;
                ctx.stroke(path);
            }
            ctx.setLineDash([]);
        }

        drawStations() {
            const ctx = this.context;
            this.hits = [];
            const entries = [...this.visible].sort((a, b) =>
                Number(Boolean(a.highlight || a.story)) - Number(Boolean(b.highlight || b.story)));
            for (const entry of entries) {
                if (entry.id === this.selection) continue;
                this.drawStation(entry, entry.pos, false);
            }
            const selected = entries.find(entry => entry.id === this.selection);
            if (this.zoom < 7.3 && this.width >= 690 && !this.route && entries.length > 23) {
                const color = '#f5ead1';
                ctx.font = '600 11px "Microsoft YaHei", sans-serif';
                ctx.lineWidth = 3;
                ctx.strokeStyle = '#263b32';
                ctx.fillStyle = color;
                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                const anchors = new Map([['云南驿', [8, -13]], ['可渡关驿道', [8, -11]],
                    ['那柯里驿站', [8, 11]], ['江苴古驿', [-49, 16]]]);
                for (const hit of this.hits) {
                    const offset = anchors.get(hit.entry.name);
                    if (!offset || hit.entry.id === this.selection) continue;
                    const [dx, dy] = offset;
                    ctx.strokeText(hit.entry.name, hit.x + dx, hit.y + dy);
                    ctx.fillText(hit.entry.name, hit.x + dx, hit.y + dy);
                }
            }
            if (selected) this.drawStation(selected, selected.pos, true);
        }

        drawStation(entry, position, selected) {
            if (!position) return;
            const ctx = this.context;
            const [x, y] = this.pixel(project(position));
            if (x < -12 || y < -12 || x > this.width + 12 || y > this.height + 12) return;
            const focus = Boolean(entry.highlight || entry.story);
            const radius = selected ? 6.5 : focus ? 4.6 : 3.1;
            const color = this.routeById.get(this.route || entry.primaryRoute)?.color || '#dfdbc4';
            if (focus || selected) {
                ctx.beginPath();
                ctx.arc(x, y, radius + (selected ? 5 : 2.5), 0, PI * 2);
                ctx.lineWidth = selected ? 1.7 : 1;
                ctx.strokeStyle = selected ? '#fff3d1' : '#e6ddbe91';
                ctx.stroke();
            }
            ctx.beginPath();
            ctx.arc(x, y, radius, 0, PI * 2);
            ctx.fillStyle = selected ? '#f1b775' : color;
            ctx.fill();
            ctx.lineWidth = 1.2;
            ctx.strokeStyle = '#243c34';
            ctx.stroke();
            this.hits.push({entry, x, y});
            if (selected) this.drawSelectionLabel(entry.name, x, y);
        }

        drawSelectionLabel(name, x, y) {
            const ctx = this.context;
            ctx.font = '600 14px "Songti SC", "Microsoft YaHei", serif';
            const width = ctx.measureText(name).width + 20;
            const height = 24;
            const left = x + 24 + width > this.width ? x - width - 24 : x + 24;
            const top = y < 50 ? y + 10 : y - 39;
            ctx.strokeStyle = '#f0d9ad';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(left > x ? left : left + width, top + height / 2);
            ctx.stroke();
            ctx.fillStyle = '#263329';
            ctx.fillRect(left, top, width, height);
            ctx.strokeStyle = '#c8b68f';
            ctx.strokeRect(left + .5, top + .5, width - 1, height - 1);
            ctx.fillStyle = '#f6edda';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(name, left + width / 2, top + height / 2);
        }

        drawOfflineImagery() {
            if (this.offlineState !== 'ready') return false;
            const image = this.offlineImage;
            const b = offlineImagery.bounds;
            const [vl, vt] = this.world([0, 0]);
            const [vr, vb] = this.world([this.width, this.height]);
            const l = max(vl, b.left), t = max(vt, b.top);
            const r = min(vr, b.right), bottom = min(vb, b.bottom);
            if (r <= l || bottom <= t) return false;
            const sx = image.naturalWidth / (b.right - b.left);
            const sy = image.naturalHeight / (b.bottom - b.top);
            const [dx, dy] = this.pixel([l, t]);
            const [ex, ey] = this.pixel([r, bottom]);
            // Crop to the viewport before resampling to keep deep zoom responsive.
            this.context.drawImage(image,
                (l - b.left) * sx, (t - b.top) * sy,
                (r - l) * sx, (bottom - t) * sy,
                dx, dy, ex - dx, ey - dy);
            return true;
        }

        drawTiles(province) {
            const ctx = this.context;
            const z = max(4, min(14, floor(this.zoom)));
            const n = pow(2, z);
            const [left, top] = this.world([0, 0]);
            const [right, bottom] = this.world([this.width, this.height]);
            const edge = this.worldSize / n;
            let ready = 0;
            let pending = 0;
            let failed = 0;
            ctx.save();
            ctx.clip(province);
            ctx.globalAlpha = .97;
            const offlineReady = this.drawOfflineImagery();
            // The bundled mosaic is sufficient for the provincial overview.
            // At closer zoom, online tiles may enhance it but never replace it with blank space.
            if ((!offlineReady || z >= 9) && navigator.onLine !== false) {
                ctx.globalAlpha = 1;
                for (let y = max(0, floor(top * n)); y <= min(n - 1, floor(bottom * n)); y++) {
                    for (let x = max(0, floor(left * n)); x <= min(n - 1, floor(right * n)); x++) {
                        // Skip tiles outside the provincial extent.
                        if ((x + 1) / n < this.bounds.left || x / n > this.bounds.right ||
                            (y + 1) / n < this.bounds.top || y / n > this.bounds.bottom) continue;
                        const tile = this.loadTile(x, y, z);
                        if (tile.status === 'ready') {
                            const [sx, sy] = this.pixel([x / n, y / n]);
                            ctx.drawImage(tile.image, sx, sy, edge + .3, edge + .3);
                            ready++;
                        } else if (tile.status === 'pending') {
                            pending++;
                        } else {
                            failed++;
                        }
                    }
                }
            }
            ctx.restore();
            this.updateAttribution(offlineReady, ready > 0);
            let message = '';
            if (offlineReady) {
                // An actual satellite raster remains visible even if all online requests fail.
                message = ready && !pending && !failed ? '' : '离线卫星影像';
            } else if (this.offlineState === 'pending' || pending) {
                message = '正在加载卫星影像…';
            } else if (ready && failed) {
                message = '部分影像已加载，点击「影像」重试';
            } else if (!ready) {
                message = '请确认 imagery 文件夹已完整解压后重试';
            }
            if (this.status.textContent !== message) this.status.textContent = message;
        }

        loadTile(x, y, z) {
            const key = [this.mode, z, x, y].join('/');
            if (this.cache.has(key)) return this.cache.get(key);
            const urls = tilesets[this.mode].urls(x, y, z);
            const tile = {image: null, status: 'pending'};
            this.cache.set(key, tile);
            if (this.cache.size > 200) this.cache.delete(this.cache.keys().next().value);
            const loadSource = index => {
                const image = new Image();
                tile.image = image;
                const settle = status => {
                    if (tile.image !== image || tile.status !== 'pending') return;
                    clearTimeout(timer);
                    image.onload = null;
                    image.onerror = null;
                    if (status === 'error') {
                        image.removeAttribute('src');
                        if (index + 1 < urls.length) {
                            loadSource(index + 1);
                            return;
                        }
                    }
                    tile.status = status;
                    this.requestDraw();
                };
                const timer = setTimeout(() => settle('error'), 15000);
                image.onload = () => settle('ready');
                image.onerror = () => settle('error');
                image.src = urls[index];
            };
            loadSource(0);
            return tile;
        }

        updateScale() {
            const kmPerPixel = 40075 * cos(latitude(this.center[1]) * toRadians) / this.worldSize;
            const target = 90 * kmPerPixel;
            const power = pow(10, floor(Math.log10(target)));
            const km = ([5, 2, 1].find(value => value * power <= target) || 1) * power;
            this.scale.style.width = Math.round(km / kmPerPixel) + 'px';
            this.scale.textContent = km >= 1 ? km + ' km' : Math.round(km * 1000) + ' m';
        }

        hit([x, y]) {
            let closest = null;
            let threshold = 11;
            for (let index = this.hits.length - 1; index >= 0; index--) {
                const item = this.hits[index];
                const distance = Math.hypot(item.x - x, item.y - y);
                if (distance < threshold) {
                    closest = item;
                    threshold = distance;
                }
            }
            return closest;
        }

        hideTooltip() {
            this.tooltip.hidden = true;
            this.canvas.classList.remove('hovering');
        }

        hover(point) {
            const item = this.hit(point);
            if (!item) return this.hideTooltip();
            this.tooltip.textContent = item.entry.name;
            this.tooltip.style.left = min(this.width - 55, max(55, item.x)) + 'px';
            this.tooltip.style.top = max(32, item.y) + 'px';
            this.tooltip.hidden = false;
            this.canvas.classList.add('hovering');
        }

        bindControls() {
            const canvas = this.canvas;
            const point = event => {
                const bounds = canvas.getBoundingClientRect();
                return [event.clientX - bounds.left, event.clientY - bounds.top];
            };
            canvas.addEventListener('pointerdown', event => {
                if (event.button !== 0) return;
                this.pointerLocations.set(event.pointerId, point(event));
                if (this.pointerLocations.size === 1) this.dragged = false;
                else this.dragged = true;
                canvas.setPointerCapture(event.pointerId);
            });
            canvas.addEventListener('pointermove', event => {
                const next = point(event);
                const old = this.pointerLocations.get(event.pointerId);
                if (!old) return this.hover(next);
                if (this.pointerLocations.size === 2) {
                    const other = [...this.pointerLocations].find(([id]) => id !== event.pointerId)[1];
                    const distance = p => Math.hypot(p[0] - other[0], p[1] - other[1]);
                    if (distance(old) > 3 && distance(next) > 3) {
                        this.zoomBy(Math.log2(distance(next) / distance(old)),
                            [(next[0] + other[0]) / 2, (next[1] + other[1]) / 2]);
                    }
                } else if (this.dragged || abs(next[0] - old[0]) + abs(next[1] - old[1]) >= 4) {
                    this.dragged = true;
                    canvas.classList.add('dragging');
                    this.shift(next[0] - old[0], next[1] - old[1]);
                } else {
                    return;
                }
                this.pointerLocations.set(event.pointerId, next);
            });
            const end = event => {
                if (!this.pointerLocations.delete(event.pointerId)) return;
                if (!this.dragged && event.type === 'pointerup') {
                    const item = this.hit(point(event));
                    if (item) this.entryClick(item.entry);
                }
                if (!this.pointerLocations.size) canvas.classList.remove('dragging');
            };
            canvas.addEventListener('pointerup', end);
            canvas.addEventListener('pointercancel', end);
            canvas.addEventListener('pointerleave', () => this.hideTooltip());
            canvas.addEventListener('wheel', event => {
                event.preventDefault();
                this.zoomBy(event.deltaY < 0 ? .22 : -.22, point(event));
            }, {passive: false});
            canvas.addEventListener('dblclick', event => this.zoomBy(.8, point(event)));
            canvas.addEventListener('keydown', event => {
                const moves = {ArrowLeft: [45, 0], ArrowRight: [-45, 0], ArrowUp: [0, 45], ArrowDown: [0, -45]};
                if (moves[event.key]) this.shift(...moves[event.key]);
                else if (event.key === '+' || event.key === '=') this.zoomBy(.7);
                else if (event.key === '-' || event.key === '−') this.zoomBy(-.7);
                else return;
                event.preventDefault();
            });
        }
    }

    window.AtlasMap = AtlasMap;
})();
