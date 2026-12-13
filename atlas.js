(() => {
    const data = window.YUNNAN_ATLAS;
    const byId = id => document.getElementById(id);
    const routeById = new Map(data.routes.map(route => [route.id, route]));
    const referenceById = new Map(data.references.map(reference => [reference.id, reference]));
    const elements = {
        search: byId('search'), results: byId('results'), filters: byId('filters'),
        legend: byId('routeLegend'), routeContext: byId('routeContext'), clearRoute: byId('clearRoute'),
        resultCount: byId('resultCount'), detail: byId('detail'),
        header: byId('detailHeader'), tabs: byId('detailTabs'), content: byId('detailContent'),
        panel: byId('mapPanel')
    };
    const state = {filter: 'all', route: '', selected: null};

    function make(tag, className, text) {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text) element.textContent = text;
        return element;
    }

    function button(label, handler, className) {
        const element = make('button', className, label);
        element.type = 'button';
        element.addEventListener('click', handler);
        return element;
    }

    function link(label, url) {
        const element = make('a', '', label);
        element.href = url;
        element.target = '_blank';
        element.rel = 'noopener';
        return element;
    }

    const location = entry => entry.sheet?.region || entry.story?.area || entry.location;
    const indexLocation = entry => location(entry).replace(/^云南省/, '');
    const normalize = value => value.toLowerCase().normalize('NFKC').replace(/[\s《》·、]/g, '');
    const searchable = data.entries.map(entry => ({
        entry,
        text: normalize([
            entry.name, ...entry.aliases, entry.location, entry.dynasty,
            entry.sheet?.id, entry.sheet?.region, entry.sheet?.place, entry.sheet?.dynasty,
            entry.sheet?.historicRegion, entry.sheet?.transport, entry.sheet?.bibliography,
            entry.story?.area, entry.story?.history, entry.story?.legend,
            ...(entry.story?.references || []).map(id => referenceById.get(id)?.title),
            ...entry.routes.map(id => routeById.get(id).name)
        ].filter(Boolean).join(' / '))
    }));
    const storyOrder = new Map([
        '邓川州驿', '云南驿', '可渡关驿道', '鲁史古镇', '杨林驿', '黑井古镇', '炼象关', '老鸦关', '响水关',
        '回蹬关', '禄脿驿', '舍资驿', '沙桥驿', '杉阳驿', '板桥驿·青龙街', '江苴古驿'
    ].map((name, index) => [name, index]));
    const map = new window.AtlasMap({
        canvas: byId('mapCanvas'), tooltip: byId('mapTooltip'), scale: byId('scale'),
        status: byId('tileStatus'), attribution: byId('attribution'), data, select: openEntry
    });

    function setPressed(element, active) {
        element.setAttribute('aria-pressed', String(active));
    }

    function renderList() {
        const search = normalize(elements.search.value);
        const matches = searchable.filter(({entry, text}) =>
            (!search || text.includes(search)) &&
            (!state.route || entry.routes.includes(state.route)) &&
            (state.filter === 'all' || entry[state.filter])
        ).map(({entry}) => entry).sort((a, b) => {
            if (search) {
                const relevance = item => normalize(item.name) === search ? 0
                    : normalize(item.name + item.aliases.join(' ')).includes(search) ? 1 : 2;
                if (relevance(a) !== relevance(b)) return relevance(a) - relevance(b);
            }
            if (state.filter === 'sheet') return a.sheet.id.localeCompare(b.sheet.id);
            return (storyOrder.get(a.name) ?? 50) - (storyOrder.get(b.name) ?? 50);
        });
        const list = document.createDocumentFragment();
        for (const entry of matches) {
            const row = make('li', 'result');
            const trigger = button('', () => openEntry(entry), 'result-button');
            trigger.dataset.entry = entry.id;
            if (state.selected?.id === entry.id) trigger.setAttribute('aria-current', 'true');
            const dot = make('span', 'result-dot');
            const route = routeById.get(entry.primaryRoute);
            dot.style.setProperty('--dot', route?.color || '#b5a581');
            dot.setAttribute('aria-hidden', 'true');
            const text = make('span');
            text.append(make('span', 'result-name', entry.name), make('span', 'result-place', indexLocation(entry)));
            const end = make('span', 'result-end');
            if (entry.story) end.append(make('span', 'story-mark', '史话'));
            else if (entry.sheet) end.append(make('span', 'result-code', entry.sheet.id));
            trigger.append(dot, text, end);
            row.append(trigger);
            list.append(row);
        }
        if (!matches.length) list.append(make('li', 'empty', '没有匹配的地点。试试其他关键词或筛选条件。'));
        elements.results.replaceChildren(list);
        elements.resultCount.textContent = matches.length + ' 条' + (state.route ? ' · ' + routeById.get(state.route).name : '');
        elements.clearRoute.hidden = !state.route;
        map.setEntries(matches, state.route);
        return matches;
    }

    function renderLegend() {
        elements.legend.replaceChildren();
        const active = routeById.get(state.route);
        elements.routeContext.hidden = !active;
        elements.routeContext.replaceChildren();
        if (active) {
            elements.routeContext.append(
                make('strong', '', active.name),
                make('p', '', active.description),
                link('查阅路线依据 ↗', active.sources[0].url)
            );
        }
        for (const route of data.routes) {
            const control = button('', () => filterRoute(state.route === route.id ? '' : route.id));
            setPressed(control, state.route === route.id);
            const key = make('span', 'legend-key');
            key.style.setProperty('--route', route.color);
            key.setAttribute('aria-hidden', 'true');
            control.append(key, route.name);
            elements.legend.append(control);
        }
    }

    function filterRoute(route) {
        state.route = route;
        closeEntry(false);
        renderLegend();
        renderList();
        map.fitRoute(route);
    }

    function section(title, text, className) {
        const block = make('section', className);
        block.append(make('h3', '', title));
        if (text) block.append(make('p', '', text));
        return block;
    }

    function definitions(fields) {
        const dl = make('dl');
        for (const [label, value] of fields) {
            if (!value) continue;
            const row = make('div');
            row.append(make('dt', '', label), make('dd', '', value));
            dl.append(row);
        }
        return dl;
    }

    function story(entry) {
        const blocks = [
            section('历史背景', entry.story.history),
            section('传说与轶事', entry.story.legend, 'oral')
        ];
        if (entry.history) {
            const original = section('驿站沿革', entry.history);
            original.append(definitions([
                ['设立时期', entry.dynasty], ['驿站职能', entry.duty],
                ['经过线路', entry.routes.map(id => routeById.get(id).name).join('、')],
                ['别名', entry.aliases.join('、')]
            ]));
            blocks.push(original);
        }
        return blocks;
    }

    function period(label, title, note) {
        const column = make('div', 'period');
        column.append(make('span', 'period-label', label), make('strong', 'period-name', title));
        if (note && note !== title) column.append(make('span', 'period-note', note));
        return column;
    }

    function difference(entry) {
        const row = entry.sheet;
        const modernRegion = indexLocation(entry).replace(/^.+?(?:自治州|州|市)(?=.{2,})/, '');
        const comparison = make('div', 'comparison');
        comparison.append(
            period('古代', row?.historicRegion || entry.story?.name || entry.name, row?.dynasty || entry.dynasty),
            period('今址', modernRegion, row?.place)
        );
        if (!row) {
            const blocks = [comparison];
            if (entry.history) blocks.push(section('驿站沿革', entry.history, 'archive-section'));
            if (entry.duty) blocks.push(section('驿站职能', entry.duty, 'archive-section'));
            return blocks;
        }
        const blocks = [comparison];
        if (row.remains) blocks.push(section('遗存状况', row.remains, 'archive-section'));
        if (row.transport) {
            const transport = section('现代交通', row.transport, 'archive-section');
            if (row.roadType) transport.append(make('span', 'road-class', row.roadType));
            blocks.push(transport);
        }
        blocks.push(definitions([
            ['类型', row.type], ['可信度', row.confidence], ['古称', row.name !== entry.name ? row.name : '']
        ]));
        return blocks;
    }

    function sources(entry) {
        const citations = new Map();
        const keyFor = title => title.match(/^《[^《》]+》(?=$|[（\s])/)?.[0] || title;
        const bookTitles = entry.sheet?.bibliography?.split(/(?<=》)\s*(?=《)/) || [];
        for (const title of bookTitles) citations.set(keyFor(title), {title});
        for (const id of entry.story?.references || []) {
            const reference = referenceById.get(id);
            if (reference) citations.set(keyFor(reference.title), reference);
        }
        const extra = entry.comparisonNote || entry.mapReference;
        if (extra) citations.set(extra.label, {title: extra.label, url: extra.url});
        const routeSources = new Map();
        for (const id of entry.routes) {
            for (const citation of routeById.get(id).sources) routeSources.set(citation.url, citation);
        }
        for (const citation of routeSources.values()) citations.set(citation.title, citation);
        const check = entry.routeCheck;
        const notice = check && make('p', 'route-note', check.text);
        if (check && extra?.url !== check.url) citations.set(check.title, check);
        if (!citations.size) {
            return [notice, make('p', 'archive-empty', '这处驿站暂未收录文献出处。')].filter(Boolean);
        }

        const list = make('ul', 'citation-list');
        for (const {title, url} of citations.values()) {
            const item = make('li');
            item.append(url ? link(title, url) : make('span', '', title));
            list.append(item);
        }
        return notice ? [notice, list] : [list];
    }

    function openEntry(entry, restoreFocus = true) {
        state.selected = entry;
        updateCurrentRow();
        elements.detail.hidden = false;
        elements.panel.classList.add('has-detail');
        const close = button('×', () => closeEntry(true), 'close-button');
        close.setAttribute('aria-label', '关闭地点详情');
        const metadata = make('div', 'detail-meta');
        metadata.append(make('strong', '', '驿站档案'), make('span', 'archive-id', entry.sheet?.id), close);
        const title = make('h2', '', entry.name);
        title.id = 'detailTitle';
        elements.detail.setAttribute('aria-labelledby', title.id);
        elements.header.replaceChildren(metadata, title, make('p', 'detail-location', location(entry)));
        const available = [
            ...(entry.story ? [['史话', story, 'story']] : []),
            ['古今对照', difference, 'comparison'],
            ['资料与出处', sources, 'sources']
        ];
        const tabs = available.map(([label, renderer, sectionName]) =>
            button(label, () => changeTab(renderer, label, sectionName))
        );
        function changeTab(renderer, label, sectionName) {
            tabs.forEach(tab => setPressed(tab, tab.textContent === label));
            elements.content.dataset.section = sectionName;
            elements.content.replaceChildren(...renderer(entry));
            elements.content.scrollTop = 0;
        }
        elements.tabs.replaceChildren(...tabs);
        tabs[0].click();
        map.setSelection(entry);
        map.focus(entry.pos);
        if (restoreFocus) close.focus({preventScroll: true});
    }

    function updateCurrentRow() {
        for (const row of elements.results.querySelectorAll('[data-entry]')) {
            if (row.dataset.entry === state.selected?.id) row.setAttribute('aria-current', 'true');
            else row.removeAttribute('aria-current');
        }
    }

    function closeEntry(restoreFocus) {
        const previous = state.selected;
        state.selected = null;
        elements.detail.hidden = true;
        elements.panel.classList.remove('has-detail');
        map.setSelection(null);
        updateCurrentRow();
        if (restoreFocus && previous) {
            const row = elements.results.querySelector('[data-entry="' + previous.id + '"]');
            (row || byId('mapCanvas')).focus({preventScroll: true});
        }
    }

    byId('recordCount').append(make('strong', '', String(data.entries.length)), '处');
    byId('storyCount').textContent = data.entries.filter(entry => entry.story).length + ' 篇史话';
    byId('routeCount').textContent = data.routes.length + ' 条线路';
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && state.selected) closeEntry(true);
    });
    for (const control of document.querySelectorAll('[data-basemap]')) {
        control.addEventListener('click', () => {
            document.querySelectorAll('[data-basemap]').forEach(item => setPressed(item, item === control));
            map.setMode(control.dataset.basemap);
        });
    }
    for (const control of elements.filters.querySelectorAll('[data-filter]')) {
        control.addEventListener('click', () => {
            state.filter = control.dataset.filter;
            elements.filters.querySelectorAll('[data-filter]').forEach(item => setPressed(item, item === control));
            closeEntry(false);
            renderList();
        });
    }
    elements.clearRoute.addEventListener('click', () => filterRoute(''));
    elements.search.addEventListener('input', () => {
        closeEntry(false);
        renderList();
    });
    elements.search.addEventListener('keydown', event => {
        if (event.key === 'Enter') elements.results.querySelector('button')?.click();
    });
    byId('zoomIn').addEventListener('click', () => map.zoomBy(.7));
    byId('zoomOut').addEventListener('click', () => map.zoomBy(-.7));
    renderLegend();
    const initialEntry = data.entries.find(entry => entry.id === 'YN-012');
    if (initialEntry && !window.matchMedia('(max-width: 650px)').matches) openEntry(initialEntry, false);
    renderList();
    map.setMode('satellite');
})();
