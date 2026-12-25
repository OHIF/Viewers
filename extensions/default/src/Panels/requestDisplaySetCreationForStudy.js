function requestDisplaySetCreationForStudy(
  dataSource,
  displaySetService,
  StudyInstanceUID,
  madeInClient
) {
  // TODO: is this already short-circuited by the map of Retrieve promises?
  if (
    displaySetService
      .getActiveDisplaySets()
      .some(displaySet => displaySet.StudyInstanceUID === StudyInstanceUID)
  ) {
    return;
  }

  return dataSource.retrieve.series.metadata({ StudyInstanceUID, madeInClient });
}

export default requestDisplaySetCreationForStudy;
