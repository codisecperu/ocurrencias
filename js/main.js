import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import { getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import { getFirestore, collection, addDoc, onSnapshot, query, where, doc, getDoc, setDoc, updateDoc, deleteDoc } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
import { setLogLevel } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";

// --- Configuración y Inicialización ---
const firebaseConfig = {
    apiKey: "AIzaSyB8KhObPmIjYU20fcclGle5ImurTbUagVA",
    authDomain: "cecop-codisec.firebaseapp.com",
    projectId: "cecop-codisec",
    storageBucket: "cecop-codisec.firebasestorage.app",
    messagingSenderId: "413453163154",
    appId: "1:413453163154:web:3fe8204264ae9dd81ee44b"
};
const appId = 'codisec-chorrillos-dev';
const ADMIN_EMAIL = "codisecperu@gmail.com";

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
setLogLevel('debug');

// --- Estado de la Aplicación ---
let currentRole = 'guest';
let currentUser = null;
let typeChartInstance = null;
let turnChartInstance = null;
let allOccurrences = [];
let unsubscribeFromOccurrences = null;
let map = null;
let heatLayer = null;
let markers = [];

// --- Referencias al DOM ---
const loginModal = document.getElementById('login-modal');
const googleSigninBtn = document.getElementById('google-signin-btn');
const authError = document.getElementById('auth-error');

const appContainer = document.getElementById('app');
const logoutBtn = document.getElementById('logout-btn');
const userEmailDisplay = document.getElementById('userEmailDisplay');
const userRoleDisplay = document.getElementById('userRoleDisplay');

const addOccurrenceBtn = document.getElementById('add-occurrence-btn');
const formModal = document.getElementById('form-modal');
const cancelBtn = document.getElementById('cancel-btn');
const occurrenceForm = document.getElementById('occurrence-form');
const occurrencesList = document.getElementById('occurrences-list');
const loadingIndicator = document.getElementById('loading');
const occurrencesTable = document.getElementById('occurrences-table');
const noOccurrencesMsg = document.getElementById('no-occurrences');

const formTitle = document.getElementById('form-title');
const editDocIdInput = document.getElementById('edit-doc-id');

// --- Lógica de Autenticación y UI ---
googleSigninBtn.addEventListener('click', async () => {
    const provider = new GoogleAuthProvider();
    try {
        authError.classList.add('hidden');
        await signInWithPopup(auth, provider);
        // onAuthStateChanged will handle the rest
    } catch (error) {
        console.error("Error de autenticación con Google:", error);
        authError.textContent = "No se pudo iniciar sesión con Google. Inténtalo de nuevo.";
        authError.classList.remove('hidden');
    }
});

logoutBtn.addEventListener('click', async () => {
    await signOut(auth);
});

onAuthStateChanged(auth, async (user) => {
    if (user) {
        currentUser = user;
        const userRef = doc(db, "users", user.uid);
        const userDoc = await getDoc(userRef);
        let userRole = 'agente'; // Default role

        if (userDoc.exists()) {
            userRole = userDoc.data().role;
        } else {
            // New user, create their profile document
            const newUserProfile = {
                email: user.email,
                displayName: user.displayName,
                photoURL: user.photoURL,
                createdAt: new Date().toISOString(),
                role: user.email === ADMIN_EMAIL ? 'admin' : 'agente'
            };
            await setDoc(userRef, newUserProfile);
            userRole = newUserProfile.role;
        }
        
        setupUIForUser(user, userRole);
        main(user, userRole);

    } else {
        currentUser = null;
        setupUIForGuest();
    }
});

const setupUIForUser = (user, userRole) => {
    currentRole = userRole;
    userEmailDisplay.textContent = user.email;
    userRoleDisplay.textContent = currentRole.charAt(0).toUpperCase() + currentRole.slice(1);

    // Show/hide elements based on role
    document.querySelectorAll('.admin-only').forEach(el => {
        el.style.display = currentRole === 'admin' ? 'revert' : 'none';
    });
    
    const isSupervisor = currentRole === 'supervisor';
    const isAdmin = currentRole === 'admin';

    // Setup event listeners for admin/supervisor buttons
    if (isAdmin || isSupervisor) {
        const exportKmlBtn = document.getElementById('export-kml-btn');
        if (exportKmlBtn) {
            exportKmlBtn.replaceWith(exportKmlBtn.cloneNode(true));
            document.getElementById('export-kml-btn').addEventListener('click', exportToKML);
        }
        const exportExcelBtn = document.getElementById('export-excel-btn');
        if (exportExcelBtn) {
            exportExcelBtn.replaceWith(exportExcelBtn.cloneNode(true));
            document.getElementById('export-excel-btn').addEventListener('click', exportToExcel);
        }
        const filterBtn = document.getElementById('filter-btn');
        if (filterBtn) {
            filterBtn.addEventListener('click', applyFilters);
        }
        const clearFilterBtn = document.getElementById('clear-filter-btn');
        if (clearFilterBtn) {
            clearFilterBtn.addEventListener('click', clearFilters);
        }
    }
    
    logoutBtn.classList.remove('hidden');
    loginModal.classList.add('hidden');
    appContainer.classList.remove('hidden');
};

const setupUIForGuest = () => {
    if (unsubscribeFromOccurrences) {
        unsubscribeFromOccurrences();
    }
    currentRole = 'guest';
    userEmailDisplay.textContent = '';
    userRoleDisplay.textContent = 'Invitado';
    
    logoutBtn.classList.add('hidden');
    appContainer.classList.add('hidden');
    loginModal.classList.remove('hidden');
    
    occurrencesList.innerHTML = '';
    if (typeChartInstance) typeChartInstance.destroy();
    if (turnChartInstance) turnChartInstance.destroy();
    typeChartInstance = null;
    turnChartInstance = null;
};

// --- Lógica Principal de Firestore ---
function main(user, userRole) {
    if (!user) return;

    const collectionPath = `/artifacts/${appId}/public/data/occurrences`;
    let q;

    // Pilar 2: No mostrar registros anulados. Esto requerirá un índice compuesto en Firebase.
    const baseQuery = where("estado", "!=", "Anulado");

    if (userRole === 'admin' || userRole === 'supervisor') {
        q = query(collection(db, collectionPath), baseQuery);
    } else { // 'agente' role
        // Pilar 2: Filtrar por UID del registrante y no mostrar anulados.
        q = query(collection(db, collectionPath), where("uid_registrante", "==", user.uid), baseQuery);
    }
    
    unsubscribeFromOccurrences = onSnapshot(q, (snapshot) => {
        loadingIndicator.style.display = 'none';
        
        allOccurrences = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));

        if (allOccurrences.length === 0) {
           occurrencesTable.classList.add('hidden');
           noOccurrencesMsg.classList.remove('hidden');
           if (currentRole === 'admin' || currentRole === 'supervisor') {
                updateAdminDashboard([]);
           }
           return;
        }

        occurrencesTable.classList.remove('hidden');
        noOccurrencesMsg.classList.add('hidden');
        
        allOccurrences.sort((a, b) => {
            const dateA = a.fecha_creacion || a.timestamp || 0;
            const dateB = b.fecha_creacion || b.timestamp || 0;
            return new Date(dateB) - new Date(dateA);
        });
        renderAllOccurrences(allOccurrences, userRole);
        
        applyFilters();

    }, (error) => {
        console.error("Error al obtener datos:", error);
        loadingIndicator.textContent = "Error al obtener datos. Es posible que necesites crear un índice en Firebase. Revisa la consola del navegador para ver el enlace.";
    });
}

const applyFilters = () => {
    const startDate = document.getElementById('start-date').value;
    const endDate = document.getElementById('end-date').value;

    let filteredOccurrences = allOccurrences;

    if (startDate && endDate) {
        const start = new Date(startDate);
        const end = new Date(endDate);
        
        end.setHours(23, 59, 59, 999);

        filteredOccurrences = allOccurrences.filter(occ => {
            if (!occ.fecha) return false;
            const occDate = new Date(occ.fecha + "T00:00:00");
            return occDate >= start && occDate <= end;
        });
    }
    
    if (currentRole === 'admin' || currentRole === 'supervisor') {
        updateAdminDashboard(filteredOccurrences);
    }
};

const clearFilters = () => {
    document.getElementById('start-date').value = '';
    document.getElementById('end-date').value = '';
    applyFilters();
};

// --- Lógica de Renderizado ---
const renderAllOccurrences = (occurrences, userRole) => {
     occurrencesList.innerHTML = '';
     occurrences.forEach(occ => renderOccurrence(occ, userRole));
};

const renderOccurrence = (data, userRole) => {
    const tr = document.createElement('tr');
    tr.className = 'bg-white border-b hover:bg-gray-50';
    const fechaHora = data.fecha ? new Date(data.fecha + 'T' + (data.hora_alerta || '00:00')).toLocaleString('es-PE') : 'N/A';
    
    const canManage = userRole === 'admin' || userRole === 'supervisor';
    let statusCellHtml = '';

    if (canManage) {
        const statuses = ['Pendiente de Revisión', 'Aprobada', 'Rechazada', 'En Proceso', 'Cerrado'];
        const options = statuses.map(s => `<option value="${s}" ${data.estado === s ? 'selected' : ''}>${s}</option>`).join('');
        statusCellHtml = `<select data-id="${data.id}" class="status-select bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-1.5">
            ${options}
        </select>`;
    } else {
        statusCellHtml = `<span class="px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${getStatusColor(data.estado)}">${data.estado || 'N/A'}</span>`;
    }

    let actionsHtml = '';
    if (userRole === 'admin') {
        actionsHtml = `<td class="px-6 py-4 admin-only" style="display: revert;">
            <button class="edit-btn text-blue-600 hover:text-blue-900 mr-4" data-id="${data.id}">Editar</button>
            <button class="delete-btn text-red-600 hover:text-red-900" data-id="${data.id}">Anular</button>
        </td>`;
    } else {
        actionsHtml = `<td class="px-6 py-4"></td>`; // Empty cell for non-admins
    }

    let evidenceCellHtml = '';
    if (data.evidencia_url) {
        evidenceCellHtml = `<a href="${data.evidencia_url}" target="_blank" class="text-blue-600 hover:underline">Ver Foto</a>`;
    } else {
        evidenceCellHtml = 'No';
    }

    tr.innerHTML = `
        <td class="px-6 py-4 font-medium">${data.nro_ocurrencia || 'N/A'}</td>
        <td class="px-6 py-4">${fechaHora}</td>
        <td class="px-6 py-4">${data.modalidad || 'N/A'}</td>
        <td class="px-6 py-4">${data.origen || 'N/A'}</td>
        <td class="px-6 py-4">${data.direccion || 'N/A'}</td>
        <td class="px-6 py-4">${statusCellHtml}</td>
        <td class="px-6 py-4">${evidenceCellHtml}</td>
        ${actionsHtml}
    `;
    occurrencesList.appendChild(tr);
};

// --- Lógica de Gráficos (Admin) ---
const initializeCharts = () => {
     if(typeChartInstance) typeChartInstance.destroy();
     if(turnChartInstance) turnChartInstance.destroy();

     const typeCtx = document.getElementById('type-chart').getContext('2d');
     typeChartInstance = new Chart(typeCtx, {
        type: 'doughnut',
        data: { labels: [], datasets: [{ data: [], backgroundColor: ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#6366F1', '#D946EF', '#EC4899'] }] },
        options: { responsive: false, maintainAspectRatio: false }
     });

     const turnCtx = document.getElementById('turn-chart').getContext('2d');
     turnChartInstance = new Chart(turnCtx, {
        type: 'bar',
        data: { labels: ['Mañana', 'Tarde', 'Noche'], datasets: [{ label: 'N° de Incidencias', data: [], backgroundColor: ['#60A5FA', '#FBBF24', '#4B5563'] }] },
        options: { responsive: false, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } }
     });
};

const updateCharts = (data) => {
    if (currentRole !== 'admin' && currentRole !== 'supervisor') return;
    if (!typeChartInstance) initializeCharts();
    
    const typeCounts = data.reduce((acc, curr) => {
        const type = curr.modalidad || 'Sin Tipo';
        acc[type] = (acc[type] || 0) + 1;
        return acc;
    }, {});
    typeChartInstance.data.labels = Object.keys(typeCounts);
    typeChartInstance.data.datasets[0].data = Object.values(typeCounts);
    typeChartInstance.update();

    const turnCounts = data.reduce((acc, curr) => {
        const turn = curr.turno;
        if(turn) acc[turn] = (acc[turn] || 0) + 1;
        return acc;
    }, {});
    turnChartInstance.data.datasets[0].data = [turnCounts['mañana'] || 0, turnCounts['tarde'] || 0, turnCounts['noche'] || 0];
    turnChartInstance.update();
};

// --- Lógica del Mapa ---
const initializeMap = () => {
    if (map) return; 
    map = L.map('map').setView([-12.16, -77.02], 13); 
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);

    setTimeout(() => {
        map.invalidateSize();
    }, 150);
}

const updateMap = (data) => {
    if (!map) return;
    
    if (heatLayer) map.removeLayer(heatLayer);
    markers.forEach(marker => map.removeLayer(marker));
    markers = [];

    const geoData = data.filter(occ => occ.latitud && occ.longitud);

    const heatPoints = geoData.map(occ => [parseFloat(occ.latitud), parseFloat(occ.longitud), 1]); 

    heatLayer = L.heatLayer(heatPoints, { 
        radius: 25, 
        blur: 15, 
        maxZoom: 17 
    }).addTo(map);

    geoData.forEach(occ => {
        const marker = L.marker([occ.latitud, occ.longitud]);
        const popupContent = `
            <b>Sector:</b> ${occ.sector_patrullaje || 'N/A'}<br>
            <b>Fecha:</b> ${occ.fecha || 'N/A'}<br>
            <b>Hora:</b> ${occ.hora_alerta || 'N/A'}<br>
            <b>Latitud:</b> ${occ.latitud}<br>
            <b>Longitud:</b> ${occ.longitud}<br>
            <b>Modalidad:</b> ${occ.modalidad || 'N/A'}
        `;
        marker.bindPopup(popupContent);
        marker.on('mouseover', function (e) {
            this.openPopup();
        });
        marker.on('mouseout', function (e) {
            this.closePopup();
        });
        markers.push(marker);
        marker.addTo(map);
    });
};

const updateAdminDashboard = (data) => {
    if (currentRole !== 'admin' && currentRole !== 'supervisor') return;
    
    // Pilar 3: Estadísticas solo con ocurrencias APROBADAS
    const statsData = data.filter(occ => occ.estado === 'Aprobada');

    initializeMap();
    updateCharts(statsData);
    updateMap(statsData);
};

const exportToExcel = () => {
    if (allOccurrences.length === 0) {
        alert('No hay datos para exportar.');
        return;
    }

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(allOccurrences);
    XLSX.utils.book_append_sheet(wb, ws, "Ocurrencias");
    XLSX.writeFile(wb, "ocurrencias.xlsx");
};

const exportToKML = () => {
    const geoData = allOccurrences.filter(occ => occ.latitud && occ.longitud);
    if (geoData.length === 0) {
        alert('No hay datos georreferenciados para exportar.');
        return;
    }

    let kmlContent = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Ocurrencias CODISEC Chorrillos</name>`;

    geoData.forEach(occ => {
        kmlContent += `
    <Placemark>
      <name>${occ.modalidad || 'Sin modalidad'}</name>
      <description>
        <![CDATA[
          <b>Sector:</b> ${occ.sector_patrullaje || 'N/A'}<br/>
          <b>Fecha:</b> ${occ.fecha || 'N/A'}<br/>
          <b>Hora Alerta:</b> ${occ.hora_alerta || 'N/A'}<br/>
          <b>Dirección:</b> ${occ.direccion || 'N/A'}
        ]]>
      </description>
      <Point>
        <coordinates>${occ.longitud},${occ.latitud},0</coordinates>
      </Point>
    </Placemark>`;
    });

    kmlContent += `
  </Document>
</kml>`;

    const blob = new Blob([kmlContent], { type: 'application/vnd.google-earth.kml+xml' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'ocurrencias.kml';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
};

// --- Lógica del Formulario (Añadir/Editar) ---
const toggleModal = (isEdit = false, data = null, docId = null) => {
    formModal.classList.toggle('hidden');
    occurrenceForm.reset();
    editDocIdInput.value = '';

    if (!formModal.classList.contains('hidden')) {
        initializeNewForm(); 
        if (isEdit && data) {
            formTitle.textContent = "Editar Ocurrencia";
            editDocIdInput.value = docId;
            
            if (data.tipo_generico) {
                tipo_generico.value = data.tipo_generico;
                tipo_generico.dispatchEvent(new Event('change'));
            }
            if (data.tipo_especifico) {
                tipo_especifico.value = data.tipo_especifico;
                tipo_especifico.dispatchEvent(new Event('change'));
            }
            if (data.modalidad) {
                modalidad.value = data.modalidad;
                modalidad.dispatchEvent(new Event('change'));
            }

            // Limpiar checkboxes de consecuencias antes de popular
            document.querySelectorAll('input[name="consecuencias[]"]').forEach(chk => chk.checked = false);

            Object.keys(data).forEach(key => {
                const input = occurrenceForm.elements[key];
                if (input) {
                    if (input instanceof RadioNodeList) {
                        const radioToSelect = document.querySelector(`input[name="${key}"][value="${data[key]}"]`);
                        if(radioToSelect) radioToSelect.checked = true;
                    } else if (key !== 'tipo_generico' && key !== 'tipo_especifico' && key !== 'modalidad') {
                        input.value = data[key];
                    }
                } 
                // Manejar el array de checkboxes 'consecuencias'
                else if (key === 'consecuencias' && Array.isArray(data[key])) {
                    data[key].forEach(value => {
                        const checkbox = document.querySelector(`input[name="consecuencias[]"][value="${value}"]`);
                        if (checkbox) checkbox.checked = true;
                    });
                }
            });
            
            // Mostrar la evidencia existente
            const evidencePreviewContainer = document.getElementById('evidence-preview-container');
            evidencePreviewContainer.innerHTML = '';
            if (data.evidencia_url) {
                const link = document.createElement('a');
                link.href = data.evidencia_url;
                link.target = '_blank';
                link.className = 'text-blue-600 hover:underline';
                
                if (/\.(jpe?g|png|gif|webp)$/i.test(data.evidencia_url)) {
                    const img = document.createElement('img');
                    img.src = data.evidencia_url;
                    img.className = 'max-h-40 rounded-md mt-2';
                    link.appendChild(img);
                } else {
                    link.textContent = 'Ver Evidencia';
                }
                evidencePreviewContainer.appendChild(link);
            }

            if(window.updatePlacaField) window.updatePlacaField(data.placa_veh);

        } else {
            formTitle.textContent = "Registrar Ocurrencia";
            generarCorrelativo();
            setTodayDate();
            if(window.updatePlacaField) window.updatePlacaField();
        }

        const activeModalidad = document.querySelector('input[name="modalidad_patrullaje"]:checked');
        if (activeModalidad) {
            activeModalidad.dispatchEvent(new Event('change'));
        }
    }
};

addOccurrenceBtn.addEventListener('click', () => toggleModal(false));
cancelBtn.addEventListener('click', () => toggleModal(false));

occurrencesList.addEventListener('click', async (e) => {
    const target = e.target;
    const docId = target.dataset.id;
    if (!docId || currentRole !== 'admin') return;

    const collectionPath = `/artifacts/${appId}/public/data/occurrences`;
    const docRef = doc(db, collectionPath, docId);

    if (target.classList.contains('edit-btn')) {
        const docSnap = await getDoc(docRef);
        if(docSnap.exists()){
             toggleModal(true, docSnap.data(), docId);
        }
    } else if (target.classList.contains('delete-btn')) {
        if (confirm('¿Estás seguro de que quieres ANULAR esta ocurrencia? La ocurrencia se ocultará pero no se borrará permanentemente.')) {
            try {
                // Pilar 2: Soft Delete - Cambiar estado a 'Anulado' y añadir auditoría
                await updateDoc(docRef, {
                    estado: 'Anulado',
                    fecha_anulacion: new Date().toISOString(),
                    anulado_por_uid: auth.currentUser.uid,
                    anulado_por_email: auth.currentUser.email
                });
            } catch (error) {
                console.error("Error al anular el documento: ", error);
                alert("Hubo un error al anular la ocurrencia.");
            }
        }
    }
});

occurrencesList.addEventListener('change', async (e) => {
    if (e.target.classList.contains('status-select')) {
        const select = e.target;
        const docId = select.dataset.id;
        const newStatus = select.value;
        
        let oldStatus = '';
        for(const option of select.options) {
            if (option.defaultSelected) {
                oldStatus = option.value;
                break;
            }
        }

        const updateData = { estado: newStatus };

        if (newStatus === 'Rechazada') {
            const justificacion = prompt('Por favor, ingrese el motivo del rechazo (obligatorio):');
            if (justificacion && justificacion.trim() !== '') {
                updateData.justificacion_rechazo = justificacion.trim();
            } else {
                alert('El motivo de rechazo es obligatorio.');
                select.value = oldStatus; // Revert if prompt is cancelled or empty
                return;
            }
        }
        
        updateData.fecha_actualizacion_estado = new Date().toISOString();
        updateData.actualizado_estado_por_uid = auth.currentUser.uid;
        updateData.actualizado_estado_por_email = auth.currentUser.email;

        const collectionPath = `/artifacts/${appId}/public/data/occurrences`;
        const docRef = doc(db, collectionPath, docId);
        try {
            await updateDoc(docRef, updateData);
        } catch (error) {
            console.error("Error updating status: ", error);
            select.value = oldStatus; // Revert on error
            alert("No se pudo actualizar el estado.");
        }
    }
});

occurrenceForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitButton = e.submitter;
    submitButton.disabled = true;
    submitButton.innerHTML = `<div class="spinner mr-2"></div> Guardando...`;

    const formData = new FormData(occurrenceForm);
    const occurrenceData = {};
    const keys = new Set();
    for (const key of formData.keys()) {
        keys.add(key);
    }
    for (const key of keys) {
        if (key === 'consecuencias[]') {
            occurrenceData.consecuencias = formData.getAll(key);
        } else {
            occurrenceData[key] = formData.get(key);
        }
    }

    delete occurrenceData.editDocId;
    const docId = editDocIdInput.value;
    const fileInput = document.getElementById('evidencia_foto');
    const file = fileInput.files[0];

    try {
        // 1. Subir la foto a Cloudinary si existe
        if (file) {
            const formData = new FormData();
            formData.append('file', file);
            formData.append('upload_preset', 'codisec'); // El preset que creaste

            const response = await fetch('https://api.cloudinary.com/v1_1/dhdkrcnt7/image/upload', {
                method: 'POST',
                body: formData,
            });

            if (response.ok) {
                const cloudinaryData = await response.json();
                occurrenceData.evidencia_url = cloudinaryData.secure_url; // Usamos la URL segura (https)
            } else {
                console.error('Error al subir la imagen a Cloudinary:', await response.text());
                alert('Hubo un error al subir la imagen de evidencia.');
                submitButton.disabled = false;
                submitButton.textContent = 'Guardar';
                return;
            }
        }
        
        // 2. Eliminar el objeto File del payload de Firestore
        delete occurrenceData.evidencia_foto;

        // 3. Guardar o actualizar el documento en Firestore
        const collectionPath = `/artifacts/${appId}/public/data/occurrences`;
        if (docId) {
            const docRef = doc(db, collectionPath, docId);
            occurrenceData.fecha_modificacion = new Date().toISOString();
            occurrenceData.modificado_por_uid = auth.currentUser.uid;
            occurrenceData.modificado_por_email = auth.currentUser.email;
            await updateDoc(docRef, occurrenceData);
        } else {
            occurrenceData.fecha_creacion = new Date().toISOString();
            occurrenceData.uid_registrante = auth.currentUser.uid;
            occurrenceData.email_registrante = auth.currentUser.email;
            occurrenceData.estado = 'Pendiente de Revisión';
            delete occurrenceData.timestamp;
            delete occurrenceData.registradoPor;
            await addDoc(collection(db, collectionPath), occurrenceData);
        }
        toggleModal(false);
    } catch (error) {
        console.error("Error al guardar documento: ", error);
        alert('Error al guardar los datos. Revisa la consola para más detalles.');
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = 'Guardar';
    }
});

// --- DATA Y FUNCIONES DEL FORMULARIO ---

const clasificador = {
    "01 EMISIÓN DE ALERTAS TEMPRANAS EN APOYO A LA PNP ,  EN  ACTIVIDADES   PRESUNTAMENTE    DELICTIVAS": {
        "0101 PRESUNTAS ACTIVIDADES CONTRA LA VIDA EL CUERPO Y LA SALUD": [
            "PRESUNTO HOMICIDIO",
            "PRESUNTO FEMINICIDIO",
            "PRESUNTO SICARIATO",
            "PRESUNTAS LESIONES LEVES Y  GRAVES",
            "PRESUNTA EXPOSICION A PELIGRO O ABANDONO DE PERSONAS (EXPOSICION, ABANDONO, OMISION DE SOCORRO Y AUXILIO)."
        ],
        "0102 PRESUNTA ACTIVIDAD CONTRA LA LIBERTAD": [
            "PRESUNTO CONTRA LA LIBERTAD PERSONAL (ACOSO, SECUESTRO)",
            "PRESUNTA TRATA DE PERSONAS",
            "PRESUNTA VIOLACION LIBERTAD SEXUAL (MAYOR Y MENOR DE EDAD, SEDUCCION, PORNOGRAFIA, TOCAMIENTOS,  ACOSO, EXHIBICIONISMO Y CHANTAJE)",
            "OTROS PRESUNTOS (LA INTIMIDAD, VIOLACION DE DOMICILIO, COMUNICACIONES, SECRETO PROFESIONAL, DE REUNION, TRABAJO, EXPRESION, PROXENETISMO Y OFENSAS AL PUDOR)"
        ],
        "0103 PRESUNTAS ACTIVIDADES CONTRA EL PATRIMONIO": [
            "PRESUNTO ROBO A PERSONAS (CELULARES, MOCHILAS, CARTERAS, BILLETERAS, RELOGES, JOYAS Y OTROS)",
            "PRESUNTO ROBO DE CASA HABITADA",
            "PRESUNTO ROBO DE GANADO (ABIGEATO)",
            "PRESUNTO ROBO A EMPRESAS PARTICULARES Y ESTATALES",
            "PRESUNTO ROBO DE VEHÍCULOS (MAYORES Y MENORES)",
            "PRESUNTO ROBO DE ACCESORIOS Y AUTOPARTES",
            "PRESUNTO ROBO A PASAJEROS EN VEHICULOS DE TRANSPORTE Y MERCANCIAS EN VEHICULOS DE CARGA Y REPARTIDORES",
            "PRESUNTO DAÑO (DAÑAR, DESTRUIR O INUTILIZAR BIEN MUEBLE O INMUEBLE)",
            "PRESUNTO HURTO A PERSONAS (CELULARES, MOCHILAS, CARTERAS, BILLETERAS, RELOJES, JOYAS Y OTROS)",
            "HURTO DE CASA HABITADA",
            "PRESUNTO HURTO DE GANADO (ABIGEATO)",
            "PRESUNTO HURTO A EMPRESAS PARTICULARES Y ESTATALES",
            "PRESUNTO HURTO DE VEHÍCULOS (MAYORES Y MENORES)",
            "PRESUNTO HURTO A PASAJEROS EN VEHICULOS DE TRANSPORTE Y MERCANCIAS EN VEHICULOS DE CARGA Y REPARTIDORES",
            "PRESUNTO OTROS (RECEPTACION, APROPIACION ILICITA, ESTAFA, EXTORSION, CHANTAJE Y USURPACION DE INMUEBLE)"
        ],
        "0104 PRESUNTAS ACTIVIDADES CONTRA LA SEG. PUB.": [
            "PRESUNTO PELIGRO COMUN (CREAR INCENDIO O EXPLOSION, CONDUCCION O MANIPULACION EN ESTADO DE EBRIEDAD O DROGADICCIÓN, FABRICACIÓN, TRAFICO O TENECIA DE ARMAS, EXPLOSIVOS Y PIROTECNICOS)",
            "PRESUNTO CONTRA EL TRANSPORTE (CONTRA LA SEGURIDAD COMUN Y ENTORPECIMIENTO DEL SERVICIO)"
        ],
        "0105 PRE. ACTIV.CONTRA LA SALUD PUB.": [
            "PRESUNTA CONTAMINACION Y PROPAGACION (CONTAMINACION DE AGUAS, ADULTERACION DE SUSTANCIAS Y COMERCIALIZACION DE PRODUCTOS NOCIVOS)",
            "PRESUNTO TRAFICO ILICITO DE DROGAS (PROMOCION, FAVORECIMIENTO, COMERCIALIZACION, PRODUCCION, MICROCOMERCIALIZACION Y POSESION)."
        ],
        "0106 PRE. ACTIV. AMBIENTALES": [
            "PRESUNT ACTIVIDAD CONTRA LOS RECURSOS NATURALES Y MEDIO AMBIENTE (CONTAMINACION, RESIDUOS PELIGROSOS Y  MINERIA ILEGAL, )",
            "PRESUNTA ACTIVIDAD CONTRA LOS RECURSOS NATURALES (TRAFICO ILEGAL DE ESPECIES ACUATICAS, FLORA Y FAUNA, TALA ILEGAL Y DEFORESTACON DE BOSQUES)"
        ],
        "0107 PRESUNTA ACTIVIDAD CONTRA LA TRANQUILIDAD PUB": [
            "PRESUNTA ACTIVIDAD CONTRA LA PAZ PUBLICA ( DISTURBIOS, APOLOGIA, ORG. CRIMINAL, BANDA Y REGLAJE O MARCAJE)",
            "PRESUNTA ACTIVIDAD TERRORISTA (PROVOCA, CREA O MANTIENE ESTADO DE ZOZOBRA, ALARMA O TERROR A LA POBLACION)",
            "OTROS PRESUNTOS (DISCRIMINACION, CONTRA LA HUMANIDAD, GENOCIDIO, DESAPARICION FORZADA Y TORTURA)"
        ],
        "0108 PRESUNTAS ACTIV. CONTRA LA ADM. PUB.": [
            "COMETIDOS POR FUNCIONARIOS PÚBLICOS (ABUSO DE AUTORIDAD, MALVERSACIÓN, OTROS)",
            "COMETIDOS POR PARTICULARES (USURPACION DE AUTORIDAD, VIOLENCIA Y RESISTENCIA, OTROS)"
        ],
        "0109 PRE. ACTIV. CONTRA LOS PODERES DEL ESTADO": [
            "REBELION (ALZARSE EN ARMAS), SEDICION (DESCONOCER AL GOBIERNO) Y MOTIN (EMPLEAR LA VIOLENCIA Y ATRIBUIRSE DERECHOS DEL PUEBLO Y HACER PETICIONES EN NOMBRE DE ESTE)"
        ]
    },
    "02 EMISION DE ALERTAS TEMPRANAS EN APOYO A LA PNP EN  PRESUNTAS  FALTAS": {
        "0201 PRESUNTA ACTIV. CONTRA CONTRA LA PERSONA": [
            "PRESUNTAS LESIONES (MUY LEVES)",
            "PRESUNTO MALTRATO (SIN LESIÓN)",
            "PRESUNTAS PELEAS CALLEJERAS CON LESIONES MUY LEVES O SIN LESIONES",
            "PRESUNTA MORDEDURA CANINA, PATADA DE CABALLO O LESIÓN DE ANIMAL DOMESTICO"
        ],
        "0202 PRESUNTA ACTIV. CONTRA EL PATRIMONIO": [
            "HURTO SIMPLE COD. PENAL PERUANO ART. 444 CUANDO LA ACCION RECAE SOBRE UN BIEN CUYO VALOR NO SOBRE PASE EL 10 % DE LA UIT.",
            "PRESUNTO DAÑO A LA PROPIEDAD MUEBLE O INMUEBLE",
            "PRESUNTO HURTO  FAMÉLICO (CONSUMIR Y NO PAGAR)",
            "PRESUNTA USURPACION BREVE Y JUEGOS PROHIBIDOS."
        ],
        "0203 PRE. ACTIV. CONTRA LA SEG. PÚBLICA": [
            "ARROJO DE BASURA O QUEMARLA CAUSANDO MOLESTIAS",
            "PRESUNTA OBSTRUCCIÓN Y ARROJO DE ESCOMBROS Y/O MATERIALES. TAMBIEN NO COLOCAR SEÑALES PREVENTIVAS EN LA VIA.",
            "CONDUCIR VEHÍCULO NO MOTORIZADO O ANIMAL A EXCESIVA VELOCIDAD /O CONFIAR VEHICULO A MENOR DE EDAD O INEXPERTO"
        ],
        "0204 PRESUNTA ACTIV. CONTRA LAS BUENAS COSTUMBRES": [
            "PRESUNTO CONSUMO DE ALCOHOL O DROGAS PERTURBANDO LA TRANQUILIDAD O SEGURIDAD DE LAS PERSONAS O SUMINISTRARLO A MENORES DE EDAD.",
            "PRESUNTA DESTRUCCIÓN DE PLANTAS",
            "PRESUNTO ACTOS DE CRUELDAD CONTRA LOS ANIMALES",
            "PRESUNTA PROPOSICIÓN INMORAL O DESHONESTA"
        ],
        "0205 PRESUNTA ACTIV. CONTRA LA TRANQUIL. PUB.": [
            "PERTURBAR ACTOS SOLEMNES O REUNIONES PÚBLICAS",
            "FALTAMIENTO DE PALABRA A UNA AUTORIDAD",
            "OCULTAR SU NOMBRE, DOMICILIO O ESTADO CIVIL A LA AUTORIDAD",
            "EL QUE NIEGA AUXILIO A UNA AUTORIDAD PARA SOCORRER A UN TERCERO",
            "PERTURBAR CON DISCUSIONES RUIDOS O MOLESTIAS ANALOGAS"
        ]
    },
    "03 EMISION DE ALERTAS TEMPRANAS EN APOYO A LA PNP Y OTRAS GERENCIAS, EN PRESUNTAS  INFRACCIONES": {
        "0301 PRESUNTOS ACCIDENTES E INFRACCIONES AL TRÁNSITO Y TRANSPORTE": [
            "PRESUNTO ATROPELLO",
            "PRESUNTO ATROPELLO Y FUGA",
            "PRESUNTO CHOQUE",
            "PRESUNTO CHOQUE Y FUGA",
            "OTROS PRESUNTOS ACCIDENTES (DESPISTE, VOLCADURA, CAIDA DE PASAJERO E INCENDIO)",
            "APOYO SUBSIDIARIO A LA PNP , PARA EL CONTROL DE TRANSITO VEHICULAR CUANDO LO SOLICITE",
            "PRESUNTO VEHÍCULO ABANDONADO",
            "VEHÍCULOS NO AUTORIZADOS O PROHIBIDOS PARA SERVICIO PÚBLICO",
            "VEHÍCULOS QUE HACEN PIQUES Y CARRERAS.",
            "PARADEROS Y VEHÍCULOS DE TRANSPORTE PÚBLICO INFORMALES",
            "VEHÍCULOS ESTACIONADOS EN ZONA PROHIBIDA",
            "OTRAS INFRACCIONES AL RGTO. DE TRÁNSITO."
        ],
        "0302 PRESUNTA ACTIV.  CONTRA LA LEY DE PROTEC. Y  BIENESTAR ANIMAL": [
            "LEY Nº 30407 - ANIMALES SENSIBLES , DOMESTICOS, DE GRANJA, SILVESTRES Y ACUÁTICOS Y ANIMALES DE COMPAÑIA O MASCOTAS. (ABANDONO DE ANIMALES EN LA VIA PUBLICA - UTILIZACION DE ANIMALES EN ESPECTACULOS DE ENTRETENIMIENTO PUBLICO O PRIVADO - LA TENENCIA, CAZA, CAPTURA, COMPRA Y VENTA PARA EL CONSUMO HUMANO DE ESPECIES ANIMALES NO DEFINIDAS COMO ANIMALES DE GRANJA, EXCEPTUANDOSE AQUELLAS SILVESTRES CRIADAS EN ZOOCRIADEROS O PROVENIENTES DE AREAS DE MANEJO AUTORIZADAS Y PELEAS DE ANIMALES  TANTO DOMESTICOS COMO SILVESTRES EN LUGARES PUBLICOS O PRIVADOS)"
        ],
        "0303 PRESUNTA ACTIV. DE PERSONAS QUE AFECTAN TRANQUILIDAD Y EL ORDEN": [
            "CAMBISTAS EN LA VÍA PÚBLICA (INTERRUMPEN TRÁNSITO PEATONAL Y VEHÍULAR)",
            "LLAMADORES,  JALADORES Y PARQUEADORES  INFORMALES (QUE GRITAN Y SE APROPIAN DE ESPACIOS PUBLICOS)",
            "RECICLADORES FORMALES O INFORMALES",
            "ORATES Y/O INDIGENTES (AGRESIVOS, QUE EXIGEN DINERO O SE POSESIONAN DE ESPACIOS, INTERRUMPIENDO ACTIVIDADES PUBLICAS O PRIVADAS)",
            "PRESUNTAS PERSONAS EN ACTITUD SOSPECHOSA",
            "PRESUNTAS PERSONAS EN VEHÍCULOS SOSPECHOSOS",
            "PRESUNTOS TRABAJADORES SEXUALES  EN LA VIA PÚBLICA (MASCULINO O FEMENINO)",
            "PRESUNTAS PERSONAS QUE MICCIONAN EN VIA PÚBLICA",
            "OTROS PRESUNTOS (ESPECIFICAR EN EL ACAPITE DATOS IMPORTANTES DEL FORMATO DE OCURRENCIAS)"
        ],
        "0304 PRESUNTAS INFRACCIONES A LAS ORDENANZAS Y LICENCIAS MUNICIPALES": [
            "COMERCIO EN VÍA PÚBLICA DISTINTA AL AUTORIZADO",
            "COMERCIO EN VÍA PÚBLICA NO AUTORIZADO",
            "COMERCIO SIN LICENCIA DE FUNCIONAMIENTO",
            "CONSTRUCCIONES SIN LICENCIA MUNICIPAL",
            "TRABAJO SEXUAL CLANDESTINO EN INMUEBLE (SALA DE MASAJES, SAUNAS Y OTROS)",
            "ESTABLECIMIENTOS EN MALAS CONDICIONES DE LIMPIEZA",
            "RUIDOS MOLESTOS",
            "OBSTRUCCION DE CALZADA, VEREDA E OTROS, SIN INDICAR VIA ALTERNA / SIN SEÑALIZACION / SIN MEDIDAS DE SEGURIDAD (CONSTRUCCIONES O REPARACIONES)",
            "INGERIR ALCOHOL EN LA VIA PUBLICA",
            "OTROS (ESPECIFICAR EN EL ACAPITE DATOS IMPORTANTES DEL FORMATO DE OCURRENCIAS)"
        ]
    },
    "04 AYUDA Y APOYO A PERSONAS Y ENTIDADES": {
        "0401 AYUDA, AUXILIO Y RESCATE DE PERSONAS": [
            "RESCATE Y AUXILIO DE PERSONAS",
            "AUXILIO VIAL",
            "MENORES Y ANCIANOS EN ESTADO DE ABANDONO",
            "APOYO AL VECINO",
            "PERSONAS EXTRAVIADAS, DESAPARECIDAS Y DESORIENTADAS",
            "APOYO AL TURISTA",
            "ENTREVISTA POR CONFLICTO VECINAL",
            "OTROS (ESPECIFICAR EN EL ACAPITE DATOS IMPORTANTES DEL FORMATO DE OCURRENCIAS)"
        ],
        "0402 APOYO A OTRAS GERENCIAS O AREAS  DE LA MUNICIPALIDAD": [
            "FISCALIZACIÓN Y OTROS (ESPECIFICAR EN EL ACAPITE DATOS IMPORTANTES DEL FORMATO DE OCURRENCIAS)"
        ],
        "0403 APOYO A OTRAS ENTIDADES": [
            "POLICÍA NACIONAL Y OTROS  (ESPECIFICAR EN EL ACAPITE DATOS IMPORTANTES DEL FORMATO DE OCURRENCIAS)"
        ]
    },
    "05 EMISION DE ALERTAS TEMPRANAS EN DESASTRES, INFRAESTRUCTURA, SERVICIOS Y ESPACIOS PÚBLICOS AFECTADOS Y EN RIESGO": {
        "0501 DESASTRES": [
            "HUAYCOS, INUNDACIONES Y DESPLAZAMIENTOS",
            "OTROS FENOMENOS NATURALES",
            "INCENDIOS",
            "AMAGO DE INCENDIOS",
            "FUGA DE GAS Y DERRAME DE SUSTANCIAS TÓXICAS",
            "CAÍDA DE PUENTES",
            "OTROS (ESPECIFICAR EN EL ACAPITE DATOS IMPORTANTES DEL FORMATO DE OCURRENCIAS)"
        ],
        "0502 INFRAESTRUCTURA Y SERVICIOS ESENCIALES AFECTADOS": [
            "CORTE DE FLUIDO ELÉCTRICO / AGUA / INTERNET /GAS / TELEFONO",
            "ANIEGOS Y/O PROBLEMAS DE DESAGUE",
            "SEMÁFOROS APAGADOS O CON DESPERFECTOS",
            "CAÍDA DE POSTES, CABLES, ÁRBOLES U OTROS",
            "VIVENDAS COLAPSADAS",
            "BUZONES SIN TAPA",
            "TRABAJO DE TERCEROS (INFORMAL Y/O SIN CONDICIONES DE SEGURIDAD)",
            "OTROS"
        ],
        "0503 ESPACIOS PÚBLICOS EN RIESGO": [
            "PARQUES Y CALLES SIN ILUMINACIÓN O DEFICIENTE",
            "OBRAS INCONCLUSAS EN LA VIA PÙBLICA",
            "CONSTRUCCIONES ABANDONADAS",
            "VIAS SEMI OBSTRUIDAS (POR BACHES PROFUNDOS O GRANCONGESTIÓN VEHICULAR)",
            "MOBILIARIO URBANO DETERIORADO Y/O FALTA DE MANTENIMIENTO",
            "VENTA DE MERCADERIA USADA (CACHINAS)",
            "TALLERES EN LA VIA PÙBLICA",
            "OTROS (ESPECIFICAR EN EL ACAPITE DATOS IMPORTANTES DEL FORMATO DE OCURRENCIAS)"
        ]
    },
    "06 ACONTECIMIENTOS ESPECIALES": {
        "0601 PREUNTOS ACONTECIMIENTOS ESPECIALES": [
            "SUICIDIO",
            "INTENTO DE SUICIDIO",
            "MUERTE REPENTINA Y/O NATURAL (ESPECIFICAR EN EL ACAPITE DATOS IMPORTANTES DEL FORMATO DE OCURRENCIAS)",
            "OTROS (ESPECIFICAR EN EL ACAPITE DATOS IMPORTANTES DEL FORMATO DE OCURRENCIAS)"
        ]
    },
    "07 OPERATIVOS": {
        "0701 OPERATIVO MUNICIPAL": [
            "OPERATIVO PREVENTIVO",
            "PROTECCIÒN ESCOLAR",
            "ACELERAMIENTO Y DESCONGESTION VEHICULAR",
            "OTROS OPERATIVOS MUNICIPALES (ESPECIFICAR EN LA SECCIÓN DATOS IMPORTANTES DEL FORMATO DE OCURRENCIAS)"
        ],
        "0702 ESTRATEGIAS Y OPERATIVOS ESPECIALES": [
            "EN APOYO A LA PNP EN PROGRAMAS PREVENTIVOS (ESPECIFICAR EN EL ACAPITE DATOS IMPORTANTES DEL FORMATO DE OCURRENCIAS)",
            "APOYO A OTRAS ENTIDADES EN PROGRAMAS PREVENTIVOS  (ESPECIFICAR EN EL ACAPITE DATOS IMPORTANTES DEL FORMATO DE OCURRENCIAS)",
            "SERENAZGO SIN FRONTERAS",
            "PATRULLAJE MIXTO (SERENAZGO, JUNTAS VECINALES Y PNP)",
            "CONTACTO Y CONTROL CIUDADANO",
            "OTROS (ESPECIFICAR EN EL ACAPITE DATOS IMPORTANTES DEL FORMATO DE OCURRENCIAS)"
        ]
    }
};

function initializeNewForm() {
    // --- GENERAR N° DE OCURRENCIA CORRELATIVO ---
    function generarCorrelativo() {
        const nroOcurrenciaInput = document.getElementById('nro_ocurrencia');
        if(!nroOcurrenciaInput) return;
        const anioActual = new Date().getFullYear();
        const correlativoCompleto = `${anioActual}-${String(allOccurrences.length + 1).padStart(5, '0')}`;
        nroOcurrenciaInput.value = correlativoCompleto;
    }
    window.generarCorrelativo = generarCorrelativo;

    // --- ESTABLECER FECHA ACTUAL ---
    function setTodayDate() {
        const fechaInput = document.getElementById('fecha');
        if(!fechaInput) return;
        const today = new Date();
        const year = today.getFullYear();
        const month = String(today.getMonth() + 1).padStart(2, '0');
        const day = String(today.getDate()).padStart(2, '0');
        const formattedDate = `${year}-${month}-${day}`;
        fechaInput.value = formattedDate;
        fechaInput.dispatchEvent(new Event('change'));
    }
    window.setTodayDate = setTodayDate;

    // Se adjuntan los event listeners una sola vez
    if(!window.formLogicInitialized) {
        
        // --- Lógica para Clasificador de Ocurrencias ---
        const tipoGenericoSelect = document.getElementById('tipo_generico');
        const tipoEspecificoSelect = document.getElementById('tipo_especifico');
        const modalidadSelect = document.getElementById('modalidad');
        const modalidadOtrosContainer = document.getElementById('modalidad_otros_container');
        const modalidadOtrosInput = document.getElementById('modalidad_otros');

        function populateSelect(select, options, placeholder) {
            select.innerHTML = `<option value="">${placeholder}</option>`;
            options.forEach(option => {
                const opt = document.createElement('option');
                opt.value = option;
                opt.textContent = option;
                select.appendChild(opt);
            });
        }

        populateSelect(tipoGenericoSelect, Object.keys(clasificador), 'Seleccione un tipo genérico...');

        tipoGenericoSelect.addEventListener('change', () => {
            const generico = tipoGenericoSelect.value;
            if (generico) {
                const especificos = Object.keys(clasificador[generico]);
                populateSelect(tipoEspecificoSelect, especificos, 'Seleccione un tipo específico...');
                tipoEspecificoSelect.disabled = false;
                modalidadSelect.innerHTML = '';
                modalidadSelect.disabled = true;
            } else {
                tipoEspecificoSelect.innerHTML = '';
                tipoEspecificoSelect.disabled = true;
                modalidadSelect.innerHTML = '';
                modalidadSelect.disabled = true;
            }
            modalidadOtrosContainer.classList.add('hidden');
        });

        tipoEspecificoSelect.addEventListener('change', () => {
            const generico = tipoGenericoSelect.value;
            const especifico = tipoEspecificoSelect.value;
            if (especifico) {
                const modalidades = clasificador[generico][especifico];
                populateSelect(modalidadSelect, modalidades, 'Seleccione una modalidad...');
                modalidadSelect.disabled = false;
            } else {
                modalidadSelect.innerHTML = '';
                modalidadSelect.disabled = true;
            }
            modalidadOtrosContainer.classList.add('hidden');
        });

        modalidadSelect.addEventListener('change', () => {
            const modalidad = modalidadSelect.value;
            if (modalidad && modalidad.toLowerCase().includes('otros')) {
                modalidadOtrosContainer.classList.remove('hidden');
            } else {
                modalidadOtrosContainer.classList.add('hidden');
                modalidadOtrosInput.value = '';
            }
        });

         // --- AUTOCOMPLETAR DÍA DE LA SEMANA ---
        document.getElementById('fecha')?.addEventListener('change', function() {
            const diaSemanaInput = document.getElementById('dia_semana');
            if (this.value) {
                const dias = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
                const fecha = new Date(this.value + 'T00:00:00');
                diaSemanaInput.value = dias[fecha.getDay()];
            } else {
                diaSemanaInput.value = '';
            }
        });
        
        // Lógica para el botón de geolocalización
        document.getElementById('getLocationBtn')?.addEventListener('click', function() {
            const getLocationBtn = this;
            const latitudInput = document.getElementById('latitud');
            const longitudInput = document.getElementById('longitud');

            if (!navigator.geolocation) {
                alert('La geolocalización no es soportada por tu navegador.');
                return;
            }

            getLocationBtn.disabled = true;
            const originalText = getLocationBtn.innerHTML;
            getLocationBtn.innerHTML = '<div class="spinner mr-2" style="border-top-color: white; border-right-color: transparent;"></div> Obteniendo...';

            function success(position) {
                const latitude = position.coords.latitude;
                const longitude = position.coords.longitude;

                latitudInput.value = latitude.toFixed(6);
                longitudInput.value = longitude.toFixed(6);

                getLocationBtn.disabled = false;
                getLocationBtn.innerHTML = originalText;
            }

            function error() {
                alert('No se pudo obtener tu ubicación. Asegúrate de haber concedido los permisos.');
                getLocationBtn.disabled = false;
                getLocationBtn.innerHTML = originalText;
            }

            navigator.geolocation.getCurrentPosition(success, error);
        });
        
        // --- CONSULTA DNI SERENO ---
        document.getElementById('dni_sereno')?.addEventListener('blur', async function() {
            const dniSerenoInput = this;
            const nombreSerenoInput = document.getElementById('nombre_sereno');
            const dniStatus = document.getElementById('dni_status');
            const dni = dniSerenoInput.value;
            
            if (dni.length !== 8) {
                dniStatus.innerHTML = '';
                return;
            }

            dniStatus.innerHTML = '<div class="spinner"></div>';
            nombreSerenoInput.value = 'Consultando...';

            const apiToken = 'sk_10213.MkMCcxbxWKOAV2G3UzZzTuFe2G77jYrY';
            const apiUrl = `https://api.apis.net.pe/v1/dni?numero=${dni}`;
            const proxyUrl = 'https://corsproxy.io/?';

            try {
                const response = await fetch(proxyUrl + apiUrl, {
                    method: 'GET',
                    headers: {
                        'Accept': 'application/json',
                        'Authorization': `Bearer ${apiToken}`
                    }
                });

                dniStatus.innerHTML = '';

                if (response.ok) {
                    const data = await response.json();
                    const fullName = `${data.apellidoPaterno} ${data.apellidoMaterno}, ${data.nombres}`;
                    nombreSerenoInput.value = fullName;
                    dniStatus.innerHTML = '<span class="ml-2 text-green-500">✔️</span>';
                } else {
                    const errorData = await response.json();
                    nombreSerenoInput.value = '';
                    dniStatus.innerHTML = `<span class="ml-2 text-red-500">❌ ${errorData.message || 'No encontrado'}</span>`;
                    console.error('API Error:', errorData.message);
                }
            } catch (error) {
                nombreSerenoInput.value = '';
                dniStatus.innerHTML = '<span class="ml-2 text-red-500">❌ Error de red</span>';
                console.error('Error al consultar la API:', error);
            }
        });

        // --- Lógica para Modalidad Patrullaje ---
        document.querySelectorAll('input[name="modalidad_patrullaje"]').forEach(radio => {
            radio.addEventListener('change', function() {
                const isIntegrado = this.value === 'integrado';
                const pnp_ape = document.getElementById('pnp_ape');
                const pnp_nom = document.getElementById('pnp_nom');
                const pnp_grado = document.getElementById('pnp_grado');
                
                if(pnp_ape) pnp_ape.disabled = !isIntegrado;
                if(pnp_nom) pnp_nom.disabled = !isIntegrado;
                if(pnp_grado) pnp_grado.disabled = !isIntegrado;

                if (!isIntegrado) {
                    if(pnp_ape) pnp_ape.value = '';
                    if(pnp_nom) pnp_nom.value = '';
                    if(pnp_grado) pnp_grado.value = '';
                }
            });
        });

        // --- Lógica condicional para Placa de Vehículo ---
        const tipoVehSelect = document.getElementById('tipo_veh');
        if (tipoVehSelect) {
            const placaContainer = document.getElementById('placa_container');
            const placasData = {
                moto: ["EU-3346", "EU-3345", "EU-3313", "EU-3357", "EU-3336", "EU-3319", "EU-3321", "EU-3354", "EU-3330", "EU-3347", "EU-3361", "EU-3332", "EU-3302", "EU-3310", "EU-3343", "EU-3334", "EU-3350", "EU-3312", "EU-3340", "EU-3308", "EU-3309", "EU5009", "EU5252", "EU5025", "EU5320", "EU5336", "EU4929", "EU4910", "EU4804", "EU4831", "EU4803", "EU5254", "EU4905", "EU5216", "EU4975", "EU5138", "EU4936", "EU4945", "EU5139", "EU-5374", "EU-5002", "EU5546", "EU5802", "EU5659", "EU5714", "EU5391", "EU-5310", "EU5806", "EU5547", "EU5890", "EU5880", "TMD-1001", "TMD-1002", "TMD-1003", "TMD-1004", "TMD-1005", "TMD-1006", "TMD-1007", "TMD-1008", "TMD-1009", "TMD-1010"],
                camioneta: ["EUD-372", "EGY-521", "EAB-813", "EAB-777", "EAB-903", "EAB-776", "EAB-832", "EAB-821", "EAB-831", "EAB-814", "EAB-798", "EUI-191", "EUI-192", "EUI-193", "EUI-194", "EUI-195", "EUI-197", "EUI-198", "EUI-199", "EUI-200", "EUI-201", "EUI-202", "EUI-203", "EUI-204", "EUI-205", "EUI-206"]
            };

            window.updatePlacaField = (placaValue = '') => {
                if (!placaContainer) return;
                const selectedType = tipoVehSelect.value;

                placaContainer.innerHTML = '<label for="placa_veh">Placa Vehículo</label>';

                if (selectedType === 'moto' || selectedType === 'camioneta') {
                    const select = document.createElement('select');
                    select.id = 'placa_veh';
                    select.name = 'placa_veh';
                    
                    let optionsHtml = '<option value="">Seleccione placa...</option>';
                    placasData[selectedType].forEach(placa => {
                        optionsHtml += `<option value="${placa}">${placa}</option>`;
                    });
                    select.innerHTML = optionsHtml;
                    if (placaValue) select.value = placaValue;
                    placaContainer.appendChild(select);
                } else {
                    const input = document.createElement('input');
                    input.type = 'text';
                    input.id = 'placa_veh';
                    input.name = 'placa_veh';
                    input.value = placaValue;
                    placaContainer.appendChild(input);
                }
            };

            tipoVehSelect.addEventListener('change', () => window.updatePlacaField());
        }

        window.formLogicInitialized = true;
    }

    // Llamar a las funciones de inicialización
    generarCorrelativo();
    setTodayDate();
}

const getStatusColor = (status) => {
    switch(status) {
        case 'Cerrado': return 'bg-green-100 text-green-800';
        case 'En Proceso': return 'bg-yellow-100 text-yellow-800';
        case 'Derivado a PNP': return 'bg-blue-100 text-blue-800';
        case 'Anulado': return 'bg-gray-100 text-gray-800';
        case 'Abierto': default: return 'bg-red-100 text-red-800';
    }
};