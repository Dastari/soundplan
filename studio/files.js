export const referenceFile = (file) =>
  file.replace('.song.json', /-v\d+[a-z]?\.song\.json$/.test(file) ? '.mp3' : '-v01.mp3');
