'use strict';

// PNG download: the server only draws SVG, so the browser makes the bitmap.
(function () {
    const button = document.getElementById('png');
    const image = document.getElementById('qr');
    const SIZE = 2048;
    button.hidden = false;
    button.addEventListener('click', async () => {
        await image.decode();
        // Whole pixels per module keep the edges sharp.
        const modules = image.naturalWidth / 8;
        const side = Math.floor(SIZE / modules) * modules;
        const canvas = document.createElement('canvas');
        canvas.width = side;
        canvas.height = side;
        canvas.getContext('2d').drawImage(image, 0, 0, side, side);
        const link = document.createElement('a');
        link.download = button.dataset.name;
        link.href = canvas.toDataURL('image/png');
        link.click();
    });
})();
